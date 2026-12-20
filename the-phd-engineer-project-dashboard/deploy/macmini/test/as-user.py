#!/usr/bin/python3 -I
"""Test-only replacement for sudo -n -u. Drop privileges without leaving sandbox-exec."""
import os
import pwd
import sys

args = sys.argv[1:]
if os.getuid() != 0 or args[:1] != ["-n"]:
    sys.exit(2)
args.pop(0)
preserve = args[:1] == ["-E"]
if preserve:
    args.pop(0)
if args[:1] == ["-H"]:
    args.pop(0)
if len(args) < 3 or args[0] != "-u" or args[1] not in ("nobody", "daemon", "_www"):
    sys.exit(2)
account = pwd.getpwnam(args[1])
args = args[2:]
if args[:1] == ["--"]:
    args.pop(0)
if not args or not account.pw_uid or not account.pw_gid:
    sys.exit(2)

env = dict(os.environ) if preserve else {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C"}
env.update(HOME=account.pw_dir, USER=account.pw_name, LOGNAME=account.pw_name)
os.setgroups([])
os.setgid(account.pw_gid)
os.setuid(account.pw_uid)
if (os.getuid(), os.geteuid(), os.getgid(), os.getegid()) != (account.pw_uid,) * 2 + (account.pw_gid,) * 2:
    sys.exit(2)
os.execvpe(args[0], args, env)
