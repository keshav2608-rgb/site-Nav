"""Run from the repository root after docker compose up --wait."""

import json
import subprocess
import sys
from typing import Any

NETWORKS = {
    "browser": {"render"},
    "worker": {"private", "render"},
    "api": {"default", "private"},
    "web": {"default"},
    "postgres": {"default", "private"},
    "redis": {"default", "private"},
}


def docker(*args: str) -> str:
    # Compose diagnostics and Alembic failures can contain connection strings.
    return subprocess.run(
        ["docker", *args], capture_output=True, text=True, check=True, timeout=60
    ).stdout.strip()


def inspect(kind: str, identifier: str, *fields: str) -> list[Any]:
    # Request only selected fields. Never retrieve the container environment.
    template = "[" + ",".join("{{json ." + field + "}}" for field in fields) + "]"
    return json.loads(docker(kind, "inspect", "--format", template, identifier))


def require(condition: bool, message: str) -> None:
    if not condition:
        raise SystemExit(message)


def verify_isolation() -> None:
    ids = {}
    project = ""
    for service, networks in NETWORKS.items():
        matches = docker("compose", "ps", "--quiet", service).splitlines()
        require(len(matches) == 1, f"{service} must have one running container")
        cid, labels, running, attached, ports, user, readonly, privileged, dropped, added, opts = (
            inspect(
                "container",
                matches[0],
                "Id",
                "Config.Labels",
                "State.Running",
                "NetworkSettings.Networks",
                "HostConfig.PortBindings",
                "Config.User",
                "HostConfig.ReadonlyRootfs",
                "HostConfig.Privileged",
                "HostConfig.CapDrop",
                "HostConfig.CapAdd",
                "HostConfig.SecurityOpt",
            )
        )
        ids[service] = cid
        owner = labels["com.docker.compose.project"]
        project = project or owner
        require(running and owner == project, f"{service} missing from running project")
        require(set(attached) == {f"{project}_{n}" for n in networks}, f"{service} network drift")
        for bindings in (ports or {}).values():
            require(
                bool(bindings) and all(b["HostIp"] == "127.0.0.1" for b in bindings),
                f"{service} exposed outside loopback",
            )
        if service in {"browser", "worker"}:
            require(not ports, f"{service} must have no published ports")
            require(
                user.split(":")[0] in {"controller", "10001"}
                and readonly
                and not privileged
                and "ALL" in (dropped or [])
                and not added
                and any(
                    o.replace("=", ":") in {"no-new-privileges:true", "no-new-privileges"}
                    for o in opts or []
                ),
                f"{service} container restrictions missing",
            )

    for network in ("private", "render"):
        internal, members = inspect("network", f"{project}_{network}", "Internal", "Containers")
        expected = {ids[s] for s, names in NETWORKS.items() if network in names}
        require(internal and set(members) == expected, f"{network} isolation failed")


def main() -> None:
    stage = "runtime isolation"
    try:
        verify_isolation()
        for args in (("current", "--check-heads"), ("check",)):
            stage = "alembic " + " ".join(args)
            docker("compose", "exec", "-T", "api", "alembic", *args)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as exc:
        sys.exit(f"Failed during {stage} ({type(exc).__name__}). Check private diagnostics.")
    print("Runtime isolation and migration parity verified.")


if __name__ == "__main__":
    main()
