//go:build !windows

package main

// Opt-in native release qualification. Only use the private test HOME the
// launcher created. Signal our own client, never a hypervisor process.
import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

func requireOK(err error) {
	if err != nil {
		panic(err)
	}
}

func expect(ok bool, reason string) {
	if !ok {
		panic(reason)
	}
}

var shortLife = limits{CPUs: 2, Memory: 4096, Disk: defaults.Disk, Idle: 12, Lifetime: 35, Command: 30}

func lifecycle() {
	c, err := newClient()
	requireOK(err)
	tmp, _ := filepath.EvalSymlinks("/tmp")
	expect(filepath.Dir(c.home) == tmp && regexp.MustCompile(`^os-life-[a-zA-Z0-9]{6}$`).MatchString(filepath.Base(c.home)), "Isolated native test home required")
	requireOK(privateDir(c.home))
	requireOK(privateDir(c.root))
	local, err := localRuntime(c, true)
	requireOK(err)
	if len(os.Args) == 3 {
		busyClient(local, os.Args[2])
		return
	}
	fmt.Println("Checking Microsandbox", sdkVersion, "on", platform())
	free, err := checkDisk(vmHome(c), 0)
	requireOK(err)
	_, err = checkDisk(vmHome(c), free*MiB)
	expect(err != nil, "Missing disk limit")
	ctx := context.Background()
	l := shortLife
	r := registry{root: c.root, origin: "https://test.invalid", owner: newID(), agent: newID()}
	p, err := r.register(object{"slug": "test", "instructions": strings.Repeat("a", 40), "url": r.origin + "/test.git", "guest": object{"workspace": true}})
	requireOK(err)
	v := newVM(c, p)
	v.local = local
	name := p.record.Name
	setup := "check-" + newID()[:8]
	defer func() {
		disks, err := local.List(ctx)
		requireOK(err)
		for _, s := range disks {
			if oneOf(s.Name(), name, setup) {
				requireOK(s.Destroy(ctx, msb.WithDestroyForce(), msb.WithDestroyTimeout(10*time.Second)))
			}
		}
		disks, err = local.List(ctx)
		requireOK(err)
		expect(len(disks) == 0, "Test disk cleanup pending")
		requireOK(os.WriteFile(filepath.Join(c.home, "clean"), []byte("yes"), 0600))
	}()
	id, pid := interruptTestClient(c, local, v, name, false)
	first := waitStopped(v, pid, l.Idle)
	fmt.Printf("Idle shutdown after client loss took %.1f s with status polling.\n", first.Seconds())
	_, err = local.capacity(l.Memory, 0)
	requireOK(err)
	before := time.Now()
	s, err := local.StartDetached(ctx, name)
	requireOK(err)
	started := time.Now()
	owns, err := s.OwnsLifecycle()
	requireOK(err)
	expect(s.ID() == id && !owns, "Replaced test disk or attached restart")
	requireOK(l.verify(s, false))
	_, err = l.capacity(s)
	requireOK(err)
	saved, err := toolCommand(s, "/bin/cat", []string{"/tmp/openswarm-lifecycle"}, "1000:1000", 5*time.Second, nil)
	requireOK(err)
	expect(string(saved) == "saved", "Lost test draft")
	fmt.Println("Restarted and read the saved draft in", started.Sub(before).Round(time.Millisecond))
	j, err := s.startJob(ctx, "/bin/sleep", []string{"90"}, "1000:1000", guestOptions{cwd: "/", timeout: 95 * time.Second})
	requireOK(err)
	defer j.Close()
	done := make(chan bool, 1)
	go func() { n, err := j.Wait(ctx); done <- err == nil && n == 0 }()
	elapsed := waitStopped(v, machinePID(os.Getpid()), l.Lifetime)
	expect(!<-done, "Busy guest exceeded lifetime")
	fmt.Printf("Stopped the busy VM after %.1f s under a %d s lifetime.\n", elapsed.Seconds(), l.Lifetime)
	_, pid = interruptTestClient(c, local, v, setup, true)
	since := time.Now()
	for time.Since(since) < time.Duration(l.Idle+10)*time.Second {
		disks, err := local.List(ctx)
		requireOK(err)
		remains := false
		for _, vm := range disks {
			if vm.Name() == setup {
				remains = true
			}
		}
		if !remains && syscall.Kill(pid, 0) == syscall.ESRCH {
			fmt.Println("Removed the interrupted setup VM and disk after", time.Since(since).Round(time.Millisecond))
			return
		}
		time.Sleep(750 * time.Millisecond)
	}
	panic("Setup VM outlived its client")
}

func busyClient(local sandboxHost, name string) {
	probe := regexp.MustCompile(`^check-[a-f0-9]{8}$`).MatchString(name)
	expect(probe || diskName.MatchString(name), "Unexpected test disk name")
	_, err := local.capacity(shortLife.Memory, shortLife.Disk*1024)
	requireOK(err)
	ctx := context.Background()
	s, err := local.Create(ctx, name, shortLife, probe)
	requireOK(err)
	owns, err := s.OwnsLifecycle()
	requireOK(err)
	expect(owns == probe, "Unexpected lifecycle ownership")
	requireOK(shortLife.verify(s, probe))
	_, err = shortLife.capacity(s)
	requireOK(err)
	const script = `import os,time
with open("/tmp/openswarm-lifecycle", "x") as f:
    f.write("saved")
    f.flush()
    os.fsync(f.fileno())
print("started", flush=True)
time.sleep(90)`
	j, err := s.startJob(ctx, "/usr/local/bin/python3", []string{"-ISB", "-c", script}, "1000:1000", guestOptions{cwd: "/", timeout: 95 * time.Second})
	requireOK(err)
	defer j.Close()
	var out string
	for {
		event, err := j.Recv(ctx)
		requireOK(err)
		if event.Kind == msb.ExecEventStdout {
			out += string(event.Data)
			if out == "started\n" {
				fmt.Println(s.ID())
			}
		}
	}
}

func machinePID(parent int) int {
	b, err := exec.Command("/usr/bin/pgrep", "-P", strconv.Itoa(parent), "-x", "msb").Output()
	requireOK(err)
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	requireOK(err)
	expect(pid > 0, "Missing VM process")
	return pid
}

func interruptTestClient(c *client, local sandboxHost, v *missionVM, name string, probe bool) (string, int) {
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()
	file, err := os.Executable()
	requireOK(err)
	cmd := exec.CommandContext(ctx, file, "--lifecycle", name)
	cmd.Env = []string{"HOME=" + c.home, "PATH=/usr/bin:/bin", "SWARM_TOKEN=openswarm-test-secret", "OPENAI_API_KEY=openswarm-test-secret", "UNRELATED_HOST_VARIABLE=openswarm-test-secret"}
	stdout, err := cmd.StdoutPipe()
	requireOK(err)
	cmd.Stderr = os.Stderr
	requireOK(cmd.Start())
	defer func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	line, err := bufio.NewReader(stdout).ReadString('\n')
	requireOK(err)
	id := strings.TrimSpace(line)
	s, err := local.Get(ctx, name)
	requireOK(err)
	expect(id != "" && s.ID() == id, "Test VM identity changed")
	if !probe {
		requireOK(save(v.file, vmRecord{ID: id, Image: imageName(), Limits: shortLife}))
		report, err := v.status()
		requireOK(err)
		expect(report.str("status") == "running" && report.flag("verified"), "Unexpected first status")
	}
	pid := machinePID(cmd.Process.Pid)
	var env []byte
	if strings.HasPrefix(platform(), "linux-") {
		env, err = os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
	} else {
		env, err = exec.Command("/bin/ps", "-E", "-p", strconv.Itoa(pid), "-o", "command=").Output()
	}
	requireOK(err)
	expect(strings.Contains(string(env), "MSB_HOME="+vmHome(c)) && !strings.Contains(string(env), "openswarm-test-secret"), "Unexpected runtime environment")
	requireOK(cmd.Process.Kill())
	var exit *exec.ExitError
	expect(errors.As(cmd.Wait(), &exit) && exit.Sys().(syscall.WaitStatus).Signal() == syscall.SIGKILL, "Expected interrupted test client")
	return id, pid
}

func waitStopped(v *missionVM, pid, seconds int) time.Duration {
	start := time.Now()
	for time.Since(start) < time.Duration(seconds+10)*time.Second {
		time.Sleep(750 * time.Millisecond)
		report, err := v.status()
		requireOK(err)
		expect(report.flag("verified") && oneOf(report.str("status"), "running", "draining", "stopped"), "Unexpected test VM state")
		if report.str("status") == "stopped" && syscall.Kill(pid, 0) == syscall.ESRCH {
			elapsed := time.Since(start)
			expect(elapsed >= time.Duration(seconds-2)*time.Second, "VM stopped early")
			report, err = v.status()
			requireOK(err)
			expect(report.str("status") == "stopped", "Status woke a stopped VM")
			return elapsed
		}
	}
	panic("VM exceeded shutdown bound")
}
