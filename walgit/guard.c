// The only callers are Quarantine::git in swarm.rs. Restrict the child to
// its private scratch directory, read-only trusted objects and Git's runtime.
#define _GNU_SOURCE
#include <fcntl.h>
#include <limits.h>
#include <stddef.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif
#define READ_ONLY (LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)
#define WRITE_SCRATCH (READ_ONLY | LANDLOCK_ACCESS_FS_WRITE_FILE | \
    LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_DIR | \
    LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE | \
    LANDLOCK_ACCESS_FS_TRUNCATE | LANDLOCK_ACCESS_FS_REFER)
#define DENY(n) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##n, 0, 1), \
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS)

static void cap(int resource, rlim_t value) {
    struct rlimit limits = {value, value};
    if (setrlimit(resource, &limits)) _exit(125);
}

static void allow(int fd, const char *path, unsigned long long permissions) {
    struct landlock_path_beneath_attr rule = {
        .parent_fd = open(path, O_PATH | O_CLOEXEC),
        .allowed_access = permissions,
    };
    if (rule.parent_fd < 0 ||
        syscall(SYS_landlock_add_rule, fd, LANDLOCK_RULE_PATH_BENEATH, &rule, 0))
        _exit(125);
    close(rule.parent_fd);
}

int main(int argc, char **argv) {
    if (argc < 2 || close_range(3, UINT_MAX, 0)) return 125;
    cap(RLIMIT_AS, 384UL << 20);
    cap(RLIMIT_CPU, 5);
    cap(RLIMIT_FSIZE, 32UL << 20);
    cap(RLIMIT_NOFILE, 64);
    cap(RLIMIT_CORE, 0);
    alarm(12);
    if (prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)) return 125;
    // Landlock ABI >= 3, including truncate protection. Never silently
    // downgrade the sandbox on a kernel that cannot enforce this ruleset.
    struct landlock_ruleset_attr rules = {
        .handled_access_fs = (LANDLOCK_ACCESS_FS_TRUNCATE << 1) - 1
    };
    int fd = syscall(SYS_landlock_create_ruleset, &rules, sizeof(rules), 0);
    if (fd < 0) return 125;
    allow(fd, ".", WRITE_SCRATCH);
    allow(fd, "../objects", READ_ONLY);
    allow(fd, "/usr/bin/git", LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_EXECUTE);
    allow(fd, "/usr/lib", READ_ONLY | LANDLOCK_ACCESS_FS_EXECUTE);
    allow(fd, "/etc/ld.so.cache", LANDLOCK_ACCESS_FS_READ_FILE);
    allow(fd, "/dev/urandom", LANDLOCK_ACCESS_FS_READ_FILE);
    allow(fd, "/dev/null", LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE);
    if (syscall(SYS_landlock_restrict_self, fd, 0)) return 125;
    close(fd);
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        DENY(socket), DENY(connect), DENY(ptrace), DENY(process_vm_readv),
        DENY(process_vm_writev), DENY(io_uring_setup), DENY(pidfd_getfd),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = {sizeof(filter)/sizeof(filter[0]), filter};
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program)) return 125;
    argv[0] = "/usr/bin/git";
    execv(argv[0], argv);
    return 125;
}
