"""Build an INTERNAL REVIEW bundle, only after candidate builds and acceptance.

No deployment is started and no tags are assigned. Uses only the standard library.
Run from any directory; --name/--output is a basename beneath repository releases/.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tarfile
import tempfile
import uuid


ROOT = Path(__file__).resolve().parents[1]
LABEL = "INTERNAL REVIEW / NOT PRODUCTION APPROVED"
INFRA_IMAGES = (
    "intelligent-vms-postgres:18", "intelligent-vms-redis:7",
    "bluenviron/mediamtx:1.21.4",
)
OLD_IMAGES = {
    "intelligent-vms-api:0.1.0": "api",
    "intelligent-vms-portable/api:0.1.0-rc3": "api",
    "intelligent-vms-web:0.1.0": "web",
    "intelligent-vms-portable/web:0.1.0-rc3": "web",
    **dict(zip(("intelligent-vms-portable/postgres:18",
                "intelligent-vms-portable/redis:7",
                "intelligent-vms-portable/mediamtx:1.21.4"), INFRA_IMAGES)),
}
TEMPLATES = (
    ".env.example", "backup.ps1", "common.ps1", "import-images.ps1",
    "install.ps1", "restore.ps1", "start.ps1", "status.ps1", "stop.ps1",
)
DOCS = (
    "PRODUCTION_READINESS.md", "PRODUCT_RESEARCH.md", "RELEASE_CHECKLIST.md",
    "HARDWARE_SIZING_GUIDE.md", "COMMERCIAL_LICENSING.md", "SECURITY_REVIEW.md",
)
IMAGE_ID = re.compile(r"sha256:[a-f0-9]{64}\Z")


def safe_name(value: str) -> str:
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}", value)
            or value.endswith(".")
            or re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])",
                            value.split(".")[0], re.I)):
        raise ValueError("Output name must be a simple, non-reserved basename")
    return value


def candidate_tag(value: str) -> str:
    # Restrict characters so a tag is safe in both YAML and PowerShell tokens.
    if (not re.fullmatch(r"[a-z0-9][a-z0-9./:_-]*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", value)
            or "//" in value or ".." in value or value.startswith("sha256:")
            or value in OLD_IMAGES or value in INFRA_IMAGES):
        raise ValueError("Supply a fresh explicit candidate image tag")
    return value


def digest(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def write(path: Path, value: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(value)


def write_json(path: Path, value: object) -> None:
    write(path, json.dumps(value, indent=2) + "\n")


def acceptance(path: Path) -> dict:
    if path.stat().st_size > 1024 * 1024:
        raise ValueError("Acceptance report exceeds 1 MiB")
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or data.get("passed") is not True:
        raise ValueError("Acceptance must have passed=true")
    result = {"passed": True}
    for key in ("image_id", "web_image_id"):
        value = data.get(key)
        if not isinstance(value, str) or not IMAGE_ID.fullmatch(value):
            raise ValueError("Acceptance requires full API and web sha256 image IDs")
        result[key] = value
    # Deliberately omit free text, paths, URLs, env, dumps and retained volumes.
    return result


def replace_images(text: str, api: str, web: str) -> str:
    mapping = {old: {"api": api, "web": web}.get(new, new)
               for old, new in OLD_IMAGES.items()}
    mapping.update({tag: tag for tag in INFRA_IMAGES})
    pattern = r"(?<![\w/.-])(?:" + "|".join(map(re.escape, mapping)) + r")(?:@sha256:[a-f0-9]{64})?(?![\w@.:-])"
    return re.sub(pattern, lambda match: mapping[match[0].split("@")[0]], text)


def review_compose(text: str, api: str, web: str) -> str:
    # Same repository-specific indentation patterns as package-portable.ps1.
    # Never call `compose config`: that would interpolate local credentials.
    text = text.replace("\r\n", "\n")
    text = re.sub(r"(?ms)^  ai-worker:\n.*?(?=^  \S|^\S|\Z)", "", text)
    text = re.sub(r"(?ms)^    build:\n.*?(?=^    \S|^  \S|^\S|\Z)", "", text)
    text = re.sub(r"(?m)^    build: \{[^\n]+\}\n", "", text)
    text = replace_images(text, api, web)
    if re.search(r"(?m)^\s*(?:build|ai-worker):", text):
        raise ValueError("Unsupported Compose layout: build or AI service remains")
    images = re.findall(r"(?m)^    image: (\S+)\s*$", text)
    if not images or set(images) - {api, web, *INFRA_IMAGES}:
        raise ValueError("Unexpected Compose images/layout; review templates first")
    return "# " + LABEL + "\n" + text


def source_file(root: Path, relative: str) -> Path:
    path = root / relative
    if (not path.is_file() or path.is_symlink()
            or not path.resolve().is_relative_to(root.resolve())):
        raise ValueError("Missing or unsafe allowlisted source: " + relative)
    return path


def stage_files(root: Path, out: Path, api: str, web: str, date: str) -> None:
    for name in TEMPLATES:
        text = source_file(root, "deployment/portable/" + name).read_text(encoding="utf-8-sig")
        if name == ".env.example":
            for line in text.splitlines():
                if "=" in line and not line.startswith("#"):
                    key, value = line.split("=", 1)
                    if any(word in key for word in ("PASSWORD", "SECRET", "AUTH")) and value.strip():
                        raise ValueError("Nonempty secret in environment example")
        if name == "import-images.ps1":
            # Docker load can move existing tags; check every name before import.
            text = '''. "$PSScriptRoot/common.ps1"
Guard
Verify-Files
# PS5.1 emits the JSON array as one pipeline object; @() would nest it.
$manifest = Get-Content images.json -Raw | ConvertFrom-Json
$existing = @(D image ls --format '{{.Repository}}:{{.Tag}}')
foreach ($entry in $manifest) {
    if ($entry.tag -in $existing) {
        $actual = D image inspect $entry.tag --format '{{.Id}}'
        if ($actual -ne $entry.id) { throw "Existing image tag preserved: $($entry.tag)" }
    }
}
D load --input images.tar
foreach ($entry in $manifest) {
    if ((D image inspect $entry.tag --format '{{.Id}}') -ne $entry.id) { throw 'Imported image ID mismatch.' }
}
'''
        write(out / name, replace_images(text, api, web))
    for name in ("setup.ps1", "configure-storage.ps1", "storage-common.ps1"):
        text = source_file(root, "scripts/" + name).read_text(encoding="utf-8-sig")
        if name != "storage-common.ps1":
            old = "$root = Split-Path $PSScriptRoot -Parent"
            if text.count(old) != 1:
                raise ValueError("Setup root pattern changed")
            text = text.replace(old, "$root = $PSScriptRoot")
        text = text.replace("./scripts/start.ps1 -Build", "./start.ps1")
        write(out / ("configure.ps1" if name == "setup.ps1" else name), replace_images(text, api, web))
    for name in ("compose.production.yml", "compose.bundled-db.yml"):
        write(out / name, review_compose(source_file(root, name).read_text(encoding="utf-8-sig"), api, web))
    for relative in ("infrastructure/mediamtx/production.yml", *("docs/" + name for name in DOCS)):
        text = source_file(root, relative).read_text(encoding="utf-8-sig")
        write(out / relative, ("<!-- " + LABEL + " -->\n\n" if relative.endswith(".md") else "") + text)
    for source, target in (("backend/requirements.lock.txt", "python-requirements.lock.txt"),
                           ("frontend/package-lock.json", "javascript-package-lock.json")):
        write(out / "licenses" / target, source_file(root, source).read_text(encoding="utf-8-sig"))
    notices = source_file(root, "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8-sig")
    notices = notices.replace(
        "No prebuilt binaries, AI model weights, or customer secrets are included in the source release archive.",
        "This internal review bundle includes prebuilt images. License materials do not constitute redistribution approval.")
    write(out / "THIRD_PARTY_NOTICES.md", f"# {LABEL}\n\n" + notices)
    write(out / "INSTALL.md", f"""# {LABEL}

Review candidate prepared {date}. For supervisor evaluation only.
Reported security scan findings for this review:

- API: **4 High** findings remain open.
- PostgreSQL: **34 High** findings in inherited image layers containing the
  removed `gosu` binary. The binary is absent from the runtime filesystem;
  removal does not erase inherited layers or resolve these scan findings.
- Web, Redis and MediaMTX: **0 High / 0 Critical** findings each in the reported scans.

No findings are suppressed, omitted or waived. These are reported scan results,
not a fresh scan performed by this packager. Rebuilt candidates require matching
scan evidence. Acceptance is not production or commercial approval.
This document makes no claim that this candidate has been deployed.

## Review installation

Use Windows x64, Docker Desktop with Linux containers, Compose v2 and PowerShell
5.1+. Docker must already be installed. Images target linux/amd64; other platforms
are unvalidated. Allow space for the bundle, image import and recording storage.

1. Check the outer TAR against its adjacent SHA-256 file using Get-FileHash.
   Extract into a new private directory and open PowerShell there.
2. Review SHA256SUMS, images.json, VALIDATION.json, PARITY.json and docs/.
   The importer verifies files and refuses to overwrite conflicting image tags.
3. Run `./install.ps1 -SelfSigned` for localhost review. This creates a fresh
   localhost certificate and prompts for an administrator and camera networks.
   For trusted TLS use `./install.ps1 -TlsDirectory C:/secure/vms-tls` instead.
4. Before starting, choose unused project and volume names in .env.production
   if another installation exists. Never reuse its database or recording volumes.
   Fresh secrets are generated locally; keep .env.production and TLS keys private.
5. Run `./start.ps1`, then `./status.ps1`. Check https://localhost:8443/, login,
   health, version and playback on the review machine. Run `./stop.ps1` to stop.

API image: `{api}`. Web image: `{web}`. All five images are in images.tar.
Start forbids pulls/builds. AI is absent. The 85% resource guard remains enabled.
Use configure-storage.ps1 -CheckOnly before selecting storage; it must be ready
and the deployment stopped before applying with -DataReady. Backup/restore are
separate explicit operations; no private backup or footage is bundled.

## Evidence and outstanding gates

VALIDATION.json retains only passed and the two accepted image IDs. It attests
only to the supplied local acceptance result. PARITY.json records workspace/image
file hashes, including API and web frontend assets. Neither proves a production
deployment. Real cameras, 60-camera capacity, long soak, security remediation,
recipient restore and licensing/source-distribution approval remain release gates.
Read docs/PRODUCTION_READINESS.md, docs/PRODUCT_RESEARCH.md and
docs/RELEASE_CHECKLIST.md; historical evidence there is not new candidate evidence.

licenses/IMAGE_LICENSES.json lists materials copied from these exact images and
paths absent from them. Minimal images may omit license texts (notably Redis and
PostgreSQL); this inventory is incomplete legal evidence. Corresponding source,
transitive frontend notices and redistribution clearance remain outstanding.
The packager does not audit historical image layers for secrets: candidate build
provenance and sanitization must be established before packaging.
""")


class DockerFailure(RuntimeError):
    def __init__(self, command: str, stderr: bytes):
        super().__init__("Docker " + command + " failed; no bundle approval granted")
        self.missing_path = b"Could not find the file" in stderr or b"No such file or directory" in stderr


def docker(*args: str, stdout=None, timeout: int = 300) -> str:
    result = subprocess.run(["docker", *args], stdout=stdout or subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=timeout, check=False)
    if result.returncode:
        raise DockerFailure(args[0], result.stderr)
    return result.stdout.decode("utf-8").strip() if stdout is None else ""


def inspect_images(tags: list[str]) -> list[dict]:
    result = []
    for tag in tags:
        meta = json.loads(docker("image", "inspect", tag))[0]
        if (meta.get("Os"), meta.get("Architecture")) != ("linux", "amd64"):
            raise ValueError("Image must target linux/amd64: " + tag)
        if not IMAGE_ID.fullmatch(meta["Id"]):
            raise ValueError("Invalid Docker image ID")
        result.append({"tag": tag, "id": meta["Id"], "platform": "linux/amd64"})
    return result


@contextmanager
def disposable(image_id: str):
    name = "vms-review-" + uuid.uuid4().hex
    # No binds, deployment env, ports or service processes. Anonymous image
    # volumes, if any, belong solely to this new container and are removed with it.
    container = docker("create", "--name", name, "--pull", "never", "--network", "none",
                       "--entrypoint", "/bin/true", image_id)
    if not re.fullmatch(r"[a-f0-9]{64}", container):
        raise ValueError("Docker create did not return a container ID")
    try:
        yield container
    finally:
        docker("rm", "--volumes", container)


def tree_hashes(root: Path) -> dict[str, str]:
    if root.is_symlink():
        raise ValueError("Symlink parity root")
    result = {}
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if any(part in {"tests", "__pycache__"} for part in relative.parts) or path.suffix == ".pyc":
            continue
        if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError("Symlink in parity tree: " + relative.as_posix())
        if path.is_file():
            result[relative.as_posix()] = digest(path)
    if not result:
        raise ValueError("Empty or missing parity source tree")
    return result


def check_parity(root: Path, container: str, local: str, remote: str, temp: Path) -> dict:
    before = tree_hashes(root / local)
    target = temp / uuid.uuid4().hex
    docker("cp", container + ":" + remote, str(target))
    actual = tree_hashes(target)
    # nginx base image contributes this unused stock page in addition to dist.
    if remote == "/usr/share/nginx/html" and "50x.html" not in before:
        actual.pop("50x.html", None)
    if before != actual or before != tree_hashes(root / local):
        raise ValueError("Source/image parity failed: " + local)
    return {"source": local, "image_path": remote, "files": before}


def image_licenses(container: str, role: str, out: Path, temp: Path) -> dict:
    paths = ["/usr/share/doc", "/usr/share/common-licenses", "/usr/share/licenses", "/LICENSE"]
    if role == "api":
        paths.append("/usr/local/lib/python3.12/site-packages")
    inventory = {"role": role, "copied": [], "unavailable": []}
    for index, source in enumerate(paths):
        archive = temp / (role + "-licenses.tar")
        # cp streams to disk, never a running container or a deployment volume.
        with archive.open("wb") as stream:
            try:
                docker("cp", container + ":" + source, "-", stdout=stream)
            except DockerFailure as error:
                if not error.missing_path:
                    raise
                # Distinguish an absent path from a vanished container/daemon.
                docker("container", "inspect", container)
                inventory["unavailable"].append(source)
                continue
        with tarfile.open(archive, "r|*") as tar:
            for member in tar:
                path = PurePosixPath(member.name)
                if (path.is_absolute() or ".." in path.parts or "\\" in member.name
                        or ":" in member.name or any(ord(char) < 32 for char in member.name)):
                    raise ValueError("Unsafe image license path")
                if not member.isfile():
                    continue
                if (path.name.lower().startswith(".env")
                        or path.suffix.lower() in {".env", ".pem", ".key", ".mp4", ".mkv", ".avi", ".dump"}):
                    continue
                is_license = any(re.match(r"(?i)^(license|copying|copyright|notice)", part) for part in path.parts)
                metadata = any(part.endswith(".dist-info") for part in path.parts) and path.name in {"METADATA", "WHEEL"}
                if not (is_license or metadata or source.endswith("common-licenses")):
                    continue
                if member.size > 16 * 1024 * 1024:
                    raise ValueError("Unexpectedly large license material")
                destination = out / "licenses" / role / str(index) / Path(*path.parts)
                destination.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as src, destination.open("xb") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
                inventory["copied"].append(destination.relative_to(out).as_posix())
        archive.unlink()
    if role in {"api", "web", "mediamtx"} and not inventory["copied"]:
        raise ValueError("Required image license materials missing: " + role)
    return inventory


def verify_saved_images(path: Path, manifest: list[dict]) -> None:
    """Verify accepted identity -> OCI platform manifest -> config, or classic ID.

containerd .Id is an index/manifest digest, while classic Docker .Id is a
config digest. Never substitute a config digest for the accepted image ID.
Seek over large layers; only bounded metadata is read into memory.
"""
    def canonical(tag):
        parts = tag.split("/")
        if len(parts) == 1 or not ("." in parts[0] or ":" in parts[0] or parts[0] == "localhost"):
            tag = "docker.io/" + tag
        if tag.startswith("docker.io/") and tag.count("/") == 1:
            tag = "docker.io/library/" + tag[len("docker.io/"):]
        return tag

    expected = {canonical(entry["tag"]): entry["id"] for entry in manifest}
    with tarfile.open(path, "r:") as tar:
        members = {}
        for member in tar:
            if member.name in members:
                raise ValueError("Duplicate Docker archive member")
            members[member.name] = member

        def metadata(name, expected_digest=None, size=None):
            member = members.get(name)
            if (member is None or not member.isfile() or member.size > 4 * 1024 * 1024
                    or (size is not None and member.size != size)):
                raise ValueError("Missing or invalid image metadata: " + name)
            with tar.extractfile(member) as stream:
                raw = stream.read(4 * 1024 * 1024 + 1)
            if expected_digest and "sha256:" + hashlib.sha256(raw).hexdigest() != expected_digest:
                raise ValueError("Image metadata digest mismatch: " + name)
            return json.loads(raw)

        def blob(descriptor):
            value = descriptor.get("digest", "")
            if not IMAGE_ID.fullmatch(value) or not isinstance(descriptor.get("size"), int):
                raise ValueError("Invalid OCI descriptor")
            return metadata("blobs/sha256/" + value[7:], value, descriptor["size"])

        runtime_manifests = {}

        def config_for(descriptor, depth=0):
            if depth > 4:
                raise ValueError("Excessive OCI index nesting")
            document = blob(descriptor)
            if "manifests" in document:
                candidates = [child for child in document["manifests"]
                              if child.get("platform", {}).get("os") == "linux"
                              and child.get("platform", {}).get("architecture") == "amd64"]
                if len(candidates) != 1:
                    raise ValueError("OCI index must identify one linux/amd64 image")
                return config_for(candidates[0], depth + 1)
            config = document.get("config", {})
            configuration = blob(config)
            if (configuration.get("os"), configuration.get("architecture")) != ("linux", "amd64"):
                raise ValueError("Saved config must target linux/amd64")
            runtime_manifests[descriptor["digest"]] = descriptor
            return config["digest"]

        saved = {}
        for entry in metadata("manifest.json"):
            config_path = entry["Config"]
            config_id = "sha256:" + PurePosixPath(config_path).name.removesuffix(".json")
            if not IMAGE_ID.fullmatch(config_id) or config_path not in {
                    config_id[7:] + ".json", "blobs/sha256/" + config_id[7:]}:
                raise ValueError("Invalid saved config path")
            metadata(config_path, config_id)
            for tag in entry.get("RepoTags") or []:
                tag = canonical(tag)
                if tag in saved:
                    raise ValueError("Duplicate tag in Docker save archive")
                saved[tag] = config_id
        if set(saved) != set(expected):
            raise ValueError("Saved tags differ from accepted manifest")
        if "index.json" in members:
            if metadata("oci-layout").get("imageLayoutVersion") != "1.0.0":
                raise ValueError("Unsupported OCI layout")
            identities, configs, attestations = {}, {}, []
            for descriptor in metadata("index.json").get("manifests", []):
                annotations = descriptor.get("annotations", {})
                tag = annotations.get("io.containerd.image.name") or annotations.get("org.opencontainers.image.ref.name", "")
                if not tag:
                    attestations.append(descriptor)
                    continue
                tag = canonical(tag)
                if tag in identities:
                    raise ValueError("Duplicate OCI image tag")
                identities[tag] = descriptor.get("digest")
                configs[tag] = config_for(descriptor)
            if identities != expected or configs != saved:
                raise ValueError("OCI image identities/configs differ from accepted manifest")
            for descriptor in attestations:
                document = blob(descriptor)
                artifact_type = "application/vnd.docker.attestation.manifest.v1+json"
                subject = document.get("subject", {})
                runtime = runtime_manifests.get(subject.get("digest"))
                if (descriptor.get("artifactType") != artifact_type
                        or document.get("artifactType") != artifact_type
                        or runtime is None
                        or any(subject.get(key) != runtime.get(key) for key in ("digest", "size", "mediaType"))
                        or descriptor.get("annotations", {}).get("io.containerd.manifest.subject") != subject.get("digest")):
                    raise ValueError("Unrecognized or unrelated OCI attestation")
                # Attestations use an empty config, not a runtime platform config.
                blob(document.get("config", {}))
                for layer in document.get("layers", []):
                    blob(layer)
        elif saved != expected:
            raise ValueError("Classic config IDs differ from accepted image IDs; OCI identity missing")


def checksums(out: Path) -> None:
    lines = []
    for path in sorted(out.rglob("*")):
        if path.is_symlink():
            raise ValueError("Bundle contains a symlink")
        if path.is_file():
            lines.append(digest(path) + "  " + path.relative_to(out).as_posix())
    write(out / "SHA256SUMS", "\n".join(lines) + "\n")


def package(root: Path, name: str, api: str, web: str, report: Path) -> Path:
    name, api, web = safe_name(name), candidate_tag(api), candidate_tag(web)
    if api == web:
        raise ValueError("API and web must have distinct candidate tags")
    accepted = acceptance(report)
    releases = root / "releases"
    if releases.is_symlink() or releases.resolve().parent != root.resolve():
        raise ValueError("releases must be a real directory inside the repository")
    out, archive = releases / name, releases / (name + ".tar")
    checksum = releases / (name + ".tar.sha256")
    if any(path.exists() or path.is_symlink() for path in (out, archive, checksum)):
        raise FileExistsError("Output already exists; choose a new review name")
    tags = [api, web, *INFRA_IMAGES]
    manifest = inspect_images(tags)
    if [accepted["image_id"], accepted["web_image_id"]] != [entry["id"] for entry in manifest[:2]]:
        raise ValueError("Acceptance image IDs do not match candidate tags")
    releases.mkdir(exist_ok=True)
    out.mkdir()  # Exclusive: never merge or overwrite any previous package.
    write(out / "INCOMPLETE", LABEL + "\nPackaging has not completed. Do not transfer.\n")
    date = datetime.now(timezone.utc).isoformat(timespec="seconds")
    stage_files(root, out, api, web, date)
    parity, licenses = [], []
    with tempfile.TemporaryDirectory(prefix="vms-review-") as temporary:
        temp = Path(temporary)
        for role, entry in zip(("api", "web", "postgres", "redis", "mediamtx"), manifest):
            with disposable(entry["id"]) as container:
                paths = [("frontend/dist", "/usr/share/nginx/html")] if role == "web" else []
                if role == "api":
                    paths = [(path, "/app/" + path) for path in
                             ("backend/app", "backend/migrations", "services/recording_engine", "frontend/dist")]
                for local, remote in paths:
                    parity.append({"id": entry["id"], **check_parity(root, container, local, remote, temp)})
                licenses.append({"id": entry["id"], **image_licenses(container, role, out, temp)})
    write_json(out / "licenses/IMAGE_LICENSES.json", {"status": LABEL, "complete_legal_inventory": False, "images": licenses})
    write_json(out / "images.json", manifest)
    write_json(out / "VALIDATION.json", accepted)
    write_json(out / "PARITY.json", {"status": LABEL, "checked_at": date, "checks": parity})
    if inspect_images(tags) != manifest:
        raise ValueError("Image tags changed during packaging")
    docker("save", "--output", str(out / "images.tar"), *tags, timeout=3600)
    verify_saved_images(out / "images.tar", manifest)
    if inspect_images(tags) != manifest:
        raise ValueError("Image tags changed while saving")
    # Catch workspace edits during potentially long license/image exports too.
    if any(tree_hashes(root / check["source"]) != check["files"] for check in parity):
        raise ValueError("Workspace changed during packaging")
    (out / "INCOMPLETE").unlink()
    try:
        checksums(out)
        with archive.open("xb") as stream, tarfile.open(fileobj=stream, mode="w|") as tar:
            tar.add(out, arcname=name)
        write(checksum, digest(archive) + "  " + archive.name + "\n")
    except Exception:
        write(out / "INCOMPLETE", "Archive/checksum creation failed. Do not transfer.\n")
        raise
    return archive


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-image", required=True)
    parser.add_argument("--web-image", required=True)
    parser.add_argument("--acceptance-report", type=Path, required=True)
    parser.add_argument("--name", "--output", default="review-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8])
    args = parser.parse_args(argv)
    try:
        archive = package(ROOT, args.name, args.api_image, args.web_image, args.acceptance_report)
    except (ValueError, OSError, RuntimeError, subprocess.TimeoutExpired, tarfile.TarError) as error:
        parser.exit(1, f"Packaging failed ({type(error).__name__}): {error}\n")
    print(f"{LABEL}\n{archive}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
