package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func credentialHelper() string {
	if runtime.GOOS == "darwin" {
		return "credential-osxkeychain"
	}
	return "credential-libsecret"
}

func (c *client) accountFile() string {
	return filepath.Join(c.root, "account-"+digest([]byte(c.origin)))
}

func (c *client) account() (object, error) {
	if !exists(c.accountFile()) {
		return nil, nil
	}
	if err := privateDir(c.root); err != nil {
		return nil, err
	}
	a, err := readRecord(c.accountFile())
	if err != nil {
		return nil, err
	}
	for _, k := range []string{"owner", "agent", "installation"} {
		if !uuid.MatchString(a.str(k)) {
			return nil, errors.New("Invalid stored credential reference")
		}
	}
	return a, nil
}

func (c *client) credential(action string, a object, token string) (string, error) {
	if err := privateDir(c.root); err != nil {
		return "", err
	}
	origin, _ := url.Parse(c.origin)
	user := "openswarm-" + fingerprint(c.origin, a["owner"], a["agent"], a["installation"])
	data := "protocol=" + origin.Scheme + "\nhost=" + origin.Host + "\nusername=" + user + "\n"
	if token != "" {
		if !validToken(token) {
			return "", errors.New("Invalid token")
		}
		data += "password=" + token + "\n"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", credentialHelper(), action)
	cmd.Dir = c.root
	cmd.Stdin = strings.NewReader(data + "\n")
	cmd.Env = []string{"GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null"}
	for _, k := range []string{"PATH", "HOME", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"} {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	fail := errors.New("OS Git credential helper unavailable. Configure " + credentialHelper() + " or set SWARM_TOKEN for this process.")
	if err := cmd.Start(); err != nil {
		return "", fail
	}
	b, err := bounded(out, 16384)
	if err != nil {
		cancel()
	}
	if cmd.Wait() != nil || err != nil {
		return "", fail
	}
	for _, line := range strings.Split(string(b), "\n") {
		if value, ok := strings.CutPrefix(line, "password="); ok {
			return value, nil
		}
	}
	return "", nil
}

type missingCredential struct{ agent string }

func (e missingCredential) Error() string {
	return "The OS credential for device " + e.agent + " is missing. Ask an operator to revoke the old grant. Use openswarm login to authorize a new device."
}

func (c *client) loadCredential() error {
	a, err := c.account()
	if err != nil || a == nil {
		return err
	}
	token, err := c.credential("get", a, "")
	if err != nil {
		return err
	}
	if token == "" {
		return missingCredential{a.str("agent")}
	}
	c.token = token
	return nil
}

func (c *client) remember(id object) error {
	entry := id.pick("owner", "agent")
	entry["installation"] = newID()
	if _, err := c.credential("store", entry, c.token); err != nil {
		return err
	}
	stored, err := c.credential("get", entry, "")
	if err == nil && stored != c.token {
		err = errors.New("Credential verification failed")
	}
	if err == nil {
		err = save(c.accountFile(), entry)
	}
	if err != nil {
		_, _ = c.credential("erase", entry, c.token)
	}
	return err
}

func (c *client) forget(a object) error {
	if _, err := c.credential("erase", a, ""); err != nil {
		return err
	}
	return os.Remove(c.accountFile())
}

func (c *client) logout() (object, error) {
	_, err := c.request("DELETE", "/tokens/current", nil, false)
	if e, ok := err.(*failure); ok {
		if e.status == 403 {
			e.message += ". Revocation unconfirmed. Retry openswarm logout with the same SWARM_API."
		}
		if e.status == 401 {
			err = nil
		}
	}
	if err != nil {
		return nil, err
	}
	if !c.developer {
		a, err := c.account()
		if err != nil {
			return nil, err
		}
		if a != nil {
			if err := c.forget(a); err != nil {
				return nil, err
			}
		}
	}
	return object{"revoked": true}, nil
}

func (c *client) login(in invocation) (object, error) {
	if c.developer {
		return nil, errors.New("Unset SWARM_TOKEN before device login")
	}
	result, err := c.authorize(in.on("json"))
	if err != nil {
		return nil, err
	}
	if in.on("agent") {
		conn, err := c.selectAgent(in.flags["agent"], true)
		if err != nil {
			return nil, err
		}
		result.merge(conn)
	}
	result.merge(object{"authenticated": true, "origin": c.origin})
	return result, save(filepath.Join(c.root, "origin"), c.origin)
}

var loginPoll = 2 * time.Second

func (c *client) authorize(machine bool) (object, error) {
	a, err := c.account()
	if err != nil {
		return nil, err
	}
	warning := ""
	if a != nil {
		id, err := c.identity(false)
		if err == nil {
			return id, nil
		}
		switch e := err.(type) {
		case missingCredential:
			warning = e.Error()
		case *failure:
			if e.status == 403 {
				e.message += ". Saved credential kept. With the same SWARM_API, retry openswarm login when access returns or run openswarm logout to revoke it."
			}
			if e.status != 401 {
				return nil, e
			}
			if err := c.forget(a); err != nil {
				return nil, err
			}
		default:
			return nil, err
		}
	}
	var buf [32]byte
	rand.Read(buf[:])
	verifier := hex.EncodeToString(buf[:])
	challenge := digest([]byte(verifier))
	device, err := c.request("POST", "/devices", object{"challenge": challenge}, true)
	if err != nil {
		return nil, err
	}
	path := "/authorize/" + challenge
	if !oneOf(device.str("path"), path, c.origin+path) {
		return nil, errors.New("Unexpected authorization origin or device")
	}
	if machine {
		prompt := object{"url": c.origin + path, "code": challenge[:8]}
		prompt.put("warning", warning)
		fmt.Fprintln(os.Stderr, string(jsonBytes(prompt)))
	} else {
		if warning != "" {
			fmt.Fprintln(os.Stderr, warning)
		}
		fmt.Fprintln(os.Stderr, "Authorize this device at "+c.origin+path+" · "+challenge[:8])
	}
	for range 140 {
		time.Sleep(loginPoll)
		result, err := c.request("POST", "/tokens", object{"verifier": verifier}, true)
		if e, ok := err.(*failure); ok && e.status < 500 {
			return nil, err
		}
		if err == nil && result.str("state") == "waiting" && !result.has("token") {
			continue
		}
		// A dropped response may have consumed the single-use verifier.
		if err != nil || !validToken(result.str("token")) {
			return nil, errors.New("Device login outcome unknown. Ask an operator to check for and revoke any new device grant before retrying.")
		}
		c.token = result.str("token")
		id, err := c.identity(true)
		if err == nil {
			err = c.remember(id)
		}
		if err == nil {
			id.put("warning", warning)
			return id, nil
		}
		if _, revokeErr := c.request("DELETE", "/tokens/current", nil, false); revokeErr != nil {
			return nil, errors.New("Login failed and the new device still needs revocation. Ask an operator to revoke it.")
		}
		return nil, err
	}
	return nil, errors.New("Login expired")
}
