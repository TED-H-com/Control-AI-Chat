#!/usr/bin/env python3
"""Read-only target identity preflight for a synthetic, stopped app restore."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

SOCKET = "unix:///var/run/docker.sock"
CADDY = "caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648"


def need(check, message):
    if not check:
        raise ValueError(message)


def one(items):
    need(isinstance(items, list) and len(items) == 1, "expected exactly one observation")
    return items[0]


def verify(compose, container, volume, guests_on_volume, app_image, caddy_image, args):
    project = args.project
    expected_vol = project + "_data"
    need(compose.get("name") == project, "unexpected effective project")
    need(set(compose["services"]) == {"app", "caddy"}, "unexpected service set")
    app, caddy = compose["services"]["app"], compose["services"]["caddy"]
    mount = one(app["volumes"])
    need(mount.get("target") == "/data" and mount.get("source") == "data"
         and mount.get("type") == "volume" and not mount.get("read_only", False),
         "unexpected app volume configuration")
    data = compose["volumes"]["data"]
    need(data["name"] == expected_vol and not data.get("external") and not data.get("driver_opts")
         and data.get("driver", "local") == "local", "unexpected effective data volume")
    need(not app.get("ports"), "app must not publish a direct port")
    port = one(caddy["ports"])
    need(port.get("host_ip") == "127.0.0.1" and str(port.get("published")) == "18080"
         and str(port.get("target")) == "80" and port.get("protocol") == "tcp"
         and caddy["image"] == CADDY, "not the pinned loopback ingress")
    labels = container["Config"]["Labels"]
    expected_labels = {"com.docker.compose.project": project,
                       "com.docker.compose.project.working_dir": str(args.repo),
                       "com.docker.compose.service": "app"}
    need(all(labels.get(k) == v for k, v in expected_labels.items())
         and labels.get("com.docker.compose.oneoff", "").lower() == "false",
         "not the generated Compose app")
    need(container["State"]["Status"] == "created" and not container["State"]["Running"],
         "app must never have been started")
    need(container["Image"] == app_image["Id"] == args.image
         and app_image["Os"] == "linux" and app_image["Architecture"] == "amd64"
         and app_image["Config"]["Labels"]["org.opencontainers.image.revision"] == args.source,
         "unexpected verified app image")
    need(caddy_image["Os"] == "linux" and caddy_image["Architecture"] == "amd64"
         and CADDY.split("@")[1] in [x.split("@", 1)[-1] for x in caddy_image["RepoDigests"]],
         "pinned Caddy missing from local store")
    actual = one(container["Mounts"])
    need(actual["Destination"] == "/data" and actual["Type"] == "volume"
         and actual["Name"] == expected_vol and actual["RW"] is True,
         "unexpected actual app mount")
    need(volume["Name"] == expected_vol and volume["Driver"] == "local"
         and volume["Scope"] == "local" and not volume["Options"]
         and volume["Labels"].get("com.docker.compose.project") == project
         and volume["Labels"].get("com.docker.compose.volume") == "data"
         and volume["Mountpoint"] == actual["Source"],
         "unexpected actual fixture volume")
    need(guests_on_volume == [container["Id"]], "fixture volume shared with other containers")


def query(args):
    project = args.project
    need(re.fullmatch(r"control-recovery-e2e-[a-z0-9]{8}", project) is not None,
         "generated project required")
    need(re.fullmatch(r"sha256:[a-f0-9]{64}", args.image) is not None
         and re.fullmatch(r"[a-f0-9]{40}", args.source) is not None, "invalid immutable pins")
    repo = args.repo
    need(repo.is_absolute() and repo == repo.resolve() and repo.name == project
         and stat.S_IMODE(repo.stat().st_mode) == 0o700 and repo.stat().st_uid == os.getuid(),
         "generated private checkout required")
    need(not any(k.startswith(("DOCKER_", "COMPOSE_")) for k in os.environ),
         "caller Docker/Compose overrides are disallowed")
    socket = Path("/var/run/docker.sock").stat()
    need(stat.S_ISSOCK(socket.st_mode), "local Docker socket required")
    base_env = dict(os.environ, DOCKER_HOST=SOCKET)

    def run(*command):
        return subprocess.run(command, cwd=repo, env=base_env, check=True, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=35).stdout
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    daemon = run("docker", "info", "--format", "{{.ID}}").strip()
    need(boot == args.guest_boot and boot != args.source_boot and daemon
         and daemon == args.guest_daemon and daemon != args.source_daemon,
         "not the independently attested guest")
    wrapper = str(repo / "scripts/compose.sh")
    config = json.loads(run(wrapper, "config", "--format", "json"))
    app = one(run(wrapper, "ps", "-aq", "app").split())
    need(re.fullmatch(r"[0-9a-f]{12,64}", app) is not None, "invalid app ID")
    expected_vol = project + "_data"
    verify(config,
           one(json.loads(run("docker", "container", "inspect", app))),
           one(json.loads(run("docker", "volume", "inspect", expected_vol))),
           run("docker", "container", "ls", "-aq", "--no-trunc", "--filter", "volume=" + expected_vol).split(),
           one(json.loads(run("docker", "image", "inspect", args.image))),
           one(json.loads(run("docker", "image", "inspect", CADDY))),
           args)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    for name in ("project", "source", "image", "guest-boot", "guest-daemon", "source-boot", "source-daemon"):
        parser.add_argument("--" + name, required=True)
    try:
        query(parser.parse_args())
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        print("synthetic restore target: FAIL (" + type(exc).__name__ + ")", file=sys.stderr)
        return 1
    print("synthetic restore target: PASS identity-only")
    return 0


if __name__ == "__main__":
    sys.exit(main())

