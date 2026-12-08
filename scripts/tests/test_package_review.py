"""Offline packaging regressions. Never invoke Docker or start a deployment."""
import io
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from scripts import package_review as review


API = "intelligent-vms-api:review-20261203"
WEB = "intelligent-vms-web:review-20261203"
IDS = ["sha256:" + char * 64 for char in "abcde"]


def tar_bytes(entries):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as tar:
        for name, value in entries.items():
            data = value.encode()
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return stream.getvalue()


def saved_fixture(tags, oci=False, attestation=False, config_platform=None):
    """Actual content hashes: accepted OCI IDs intentionally differ from configs."""
    files, saved, index, manifest = {}, [], [], []
    def blob(value):
        raw = json.dumps(value)
        digest = hashlib.sha256(raw.encode()).hexdigest()
        files["blobs/sha256/" + digest] = raw
        return {"digest": "sha256:" + digest, "size": len(raw.encode())}
    for tag in tags:
        config = blob({"os": "linux", "architecture": "amd64", "fixture": tag, **(config_platform or {})})
        image_id = config["digest"]
        saved.append({"Config": "blobs/sha256/" + image_id[7:], "RepoTags": [tag]})
        if oci:
            image = blob({"schemaVersion": 2, "config": config, "layers": []})
            image["mediaType"] = "application/vnd.oci.image.manifest.v1+json"
            image["platform"] = {"os": "linux", "architecture": "amd64"}
            descriptor = blob({"schemaVersion": 2, "manifests": [image]})
            descriptor["annotations"] = {"io.containerd.image.name": "docker.io/" + ("library/" if "/" not in tag else "") + tag,
                                         "org.opencontainers.image.ref.name": tag.rsplit(":", 1)[1]}
            index.append(descriptor)
            image_id = descriptor["digest"]
        manifest.append({"tag": tag, "id": image_id, "platform": "linux/amd64"})
    files["manifest.json"] = json.dumps(saved)
    if oci:
        if attestation:
            artifact_type = "application/vnd.docker.attestation.manifest.v1+json"
            subject = {key: image[key] for key in ("digest", "size", "mediaType")}
            descriptor = blob({"schemaVersion": 2, "artifactType": artifact_type,
                               "subject": subject, "config": blob({}),
                               "layers": [blob({"predicateType": "test-provenance"})]})
            descriptor["artifactType"] = artifact_type
            descriptor["annotations"] = {"io.containerd.manifest.subject": subject["digest"]}
            index.append(descriptor)
        files["index.json"] = json.dumps({"schemaVersion": 2, "manifests": index})
        files["oci-layout"] = json.dumps({"imageLayoutVersion": "1.0.0"})
    return files, manifest


class PackageReviewTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.report = self.root / "acceptance.json"
        self.report.write_text(json.dumps({"passed": True, "image_id": IDS[0], "web_image_id": IDS[1],
                                           "password": "PRIVATE", "url": "rtsp://secret", "retained_volumes": ["customer"]}))
        self.manifest = [{"tag": tag, "id": image, "platform": "linux/amd64"}
                         for tag, image in zip([API, WEB, *review.INFRA_IMAGES], IDS)]

    def test_safe_names_and_candidate_tags(self):
        self.assertEqual(review.safe_name("review-2026.12_03"), "review-2026.12_03")
        for bad in ("", ".", "..", "../x", "a/b", "a\\b", "C:x", "a ", "x.", "CON", "nul.tar", "COM1", "a\nx"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                review.safe_name(bad)
        self.assertEqual(review.candidate_tag("localhost:5000/review/api:rc1"), "localhost:5000/review/api:rc1")
        for bad in ("api", "-api:tag", "api:tag;whoami", "api:$(x)", "api:tag\n", "api:tag@sha256:abc", *review.OLD_IMAGES, *review.INFRA_IMAGES):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                review.candidate_tag(bad)

    def test_acceptance_is_strict_and_sanitized(self):
        self.assertEqual(review.acceptance(self.report), {"passed": True, "image_id": IDS[0], "web_image_id": IDS[1]})
        for changes in ({"passed": 1}, {"passed": "true"}, {"passed": False}, {"image_id": "short"}, {"web_image_id": None}):
            value = {"passed": True, "image_id": IDS[0], "web_image_id": IDS[1], **changes}
            self.report.write_text(json.dumps(value))
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                review.acceptance(self.report)

    def test_repository_compose_preserves_placeholders_and_security(self):
        for name in ("compose.production.yml", "compose.bundled-db.yml"):
            text = (review.ROOT / name).read_text()
            result = review.review_compose(text, API, WEB)
            self.assertEqual(result, review.review_compose(text.replace("\n", "\r\n"), API, WEB))
            self.assertNotIn("    build:", result)
            self.assertNotIn("  ai-worker:", result)
            self.assertIn("no-new-privileges:true", result)
            self.assertIn("${POSTGRES_PASSWORD", result)
            self.assertIn(review.LABEL, result)
            if name == "compose.production.yml":
                self.assertEqual(result.count("image: " + API), 4)
                self.assertIn("image: " + WEB, result)
                self.assertIn("${VMS_MAX_ADMITTED_CAMERAS:-${VMS_MAX_RECORDERS:-16}}", result)
                self.assertIn("${VMS_RESOURCE_BLOCK:-85}", result)
                self.assertIn("image: " + review.INFRA_IMAGES[2] + "\n", result)
        for bad in ("services:\n  x:\n    image: unknown:latest\n", "services:\n  x:\n    build: .\n    image: " + API + "\n"):
            with self.assertRaises(ValueError):
                review.review_compose(bad, API, WEB)

    def test_replacement_handles_portable_tags_pins_and_boundaries(self):
        source = "intelligent-vms-portable/api:0.1.0-rc3@" + IDS[0] + " intelligent-vms-web:0.1.0"
        self.assertEqual(review.replace_images(source, API, WEB), API + " " + WEB)
        unchanged = "intelligent-vms-api:0.1.0-other"
        self.assertEqual(review.replace_images(unchanged, API, WEB), unchanged)

    def test_staging_uses_allowlist_and_rewrites_installation(self):
        out = self.root / "bundle"
        review.stage_files(review.ROOT, out, API, WEB, "2026-12-03")
        self.assertIn("$root = $PSScriptRoot", (out / "configure.ps1").read_text())
        self.assertNotIn("Split-Path $PSScriptRoot -Parent", (out / "configure-storage.ps1").read_text())
        self.assertIn(API + " openssl", (out / "install.ps1").read_text())
        install = (out / "INSTALL.md").read_text()
        for required in (review.LABEL, "2026-12-03", "4 High", "./install.ps1 -SelfSigned", "./start.ps1"):
            self.assertIn(required, install)
        for required in ("API: **4 High**", "PostgreSQL: **34 High**", "inherited image layers",
                         "removed `gosu` binary", "absent from the runtime filesystem",
                         "Web, Redis and MediaMTX: **0 High / 0 Critical**", "No findings are suppressed, omitted or waived"):
            self.assertIn(required, install)
        importer = (out / "import-images.ps1").read_text()
        self.assertLess(importer.index("Existing image tag preserved"), importer.index("D load"))
        paths = {path.relative_to(out).as_posix() for path in out.rglob("*") if path.is_file()}
        self.assertNotIn(".env.production", paths)
        self.assertFalse(any("release-evidence" in path or "storage/" in path or "tls/" in path for path in paths))
        self.assertEqual(len(paths), len(review.TEMPLATES) + len(review.DOCS) + 10)

    def test_allowlist_ignores_private_files_and_rejects_secret_template(self):
        # A synthetic tree makes private source data visibly different from output.
        for relative in (".env.production", "deployment/portable/private.env", "docs/release-evidence/secret.json", "storage/camera.mp4"):
            review.write(self.root / relative, "PRIVATE")
        for name in review.TEMPLATES:
            review.write(self.root / "deployment/portable" / name, "POSTGRES_PASSWORD=PRIVATE\n" if name == ".env.example" else "template")
        with self.assertRaisesRegex(ValueError, "Nonempty secret"):
            review.stage_files(self.root, self.root / "out", API, WEB, "date")
        self.assertFalse((self.root / "out/.env.production").exists())

    def test_generated_importer_in_real_powershell_with_offline_docker_stub(self):
        shell = shutil.which("powershell") or shutil.which("pwsh")
        if shell is None:
            self.skipTest("PowerShell required for importer runtime regression")
        out = self.root / "bundle"
        review.stage_files(review.ROOT, out, API, WEB, "2026-12-03")
        review.write_json(out / "images.json", self.manifest)
        # Execute the actual generated importer. Replace only its common helpers
        # inside this disposable fixture: no Docker invocation or image loading.
        (out / "common.ps1").write_text('''$ErrorActionPreference = 'Stop'
$script:expected = Get-Content images.json -Raw | ConvertFrom-Json
$script:mode = Get-Content mode.txt
$script:loaded = $false
function Guard {}
function Verify-Files {}
function D {
    Add-Content calls.txt ($args -join ' ')
    if ($args[0] -eq 'load') { $script:loaded = $true; return }
    if ($args[0] -eq 'image' -and $args[1] -eq 'ls') {
        foreach ($item in $script:expected) { $item.tag }
        return
    }
    if ($args[0] -eq 'image' -and $args[1] -eq 'inspect') {
        if ($args[2] -isnot [string]) { throw 'Expected one scalar image tag' }
        $tag = $args[2]
        $matches = @($script:expected | Where-Object { $_.tag -eq $tag })
        if ($matches.Count -ne 1) { throw 'Unexpected image tag' }
        if ($tag -eq $script:expected[0].tag -and
            ($script:mode -eq 'conflict' -or ($script:mode -eq 'after-load' -and $script:loaded))) {
            return ('sha256:' + ('f' * 64))
        }
        return $matches[0].id
    }
    throw 'Unexpected Docker command'
}
''', encoding="utf-8")
        for mode in ("matching", "conflict", "after-load"):
            with self.subTest(mode=mode):
                (out / "mode.txt").write_text(mode, encoding="utf-8")
                (out / "calls.txt").write_text("", encoding="utf-8")
                result = subprocess.run(
                    [shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
                     "try { & './import-images.ps1'; exit 0 } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"],
                    cwd=out, capture_output=True, text=True, timeout=30, check=False)
                calls = (out / "calls.txt").read_text(encoding="utf-8-sig").splitlines()
                if mode == "conflict":
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("Existing image tag preserved", result.stderr)
                    self.assertFalse(any(call.startswith("load ") for call in calls))
                else:
                    self.assertEqual(sum(call.startswith("load ") for call in calls), 1)
                    if mode == "matching":
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(sum(call.startswith("image inspect ") for call in calls), 10)
                    else:
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn("Imported image ID mismatch", result.stderr)

    def test_existing_outputs_rejected_before_docker(self):
        for suffix in ("", ".tar", ".tar.sha256"):
            with self.subTest(suffix=suffix):
                path = self.root / "releases" / ("candidate" + suffix)
                review.write(path, "keep")
                with patch.object(review, "docker") as docker, self.assertRaises(FileExistsError):
                    review.package(self.root, "candidate", API, WEB, self.report)
                docker.assert_not_called()
                self.assertEqual(path.read_text(), "keep")
                path.unlink()

    def test_acceptance_mismatch_does_not_create_output(self):
        with patch.object(review, "inspect_images", return_value=list(reversed(self.manifest))), self.assertRaisesRegex(ValueError, "Acceptance image IDs"):
            review.package(self.root, "candidate", API, WEB, self.report)
        self.assertFalse((self.root / "releases").exists())

    def test_inspection_requires_platform_and_uses_exact_tags(self):
        with patch.object(review, "docker", return_value=json.dumps([{"Id": IDS[0], "Os": "linux", "Architecture": "amd64"}])) as docker:
            self.assertEqual(review.inspect_images([API])[0]["id"], IDS[0])
            docker.assert_called_once_with("image", "inspect", API)
        with patch.object(review, "docker", return_value=json.dumps([{"Id": IDS[0], "Os": "linux", "Architecture": "arm64"}])), self.assertRaises(ValueError):
            review.inspect_images([API])

    def test_disposable_cleanup_on_failure_without_starting(self):
        container = "f" * 64
        with patch.object(review, "docker", return_value=container) as docker:
            with self.assertRaisesRegex(RuntimeError, "parity"):
                with review.disposable(IDS[0]):
                    raise RuntimeError("parity")
        self.assertEqual([call.args[0] for call in docker.call_args_list], ["create", "rm"])
        self.assertIn("--pull", docker.call_args_list[0].args)
        self.assertIn("none", docker.call_args_list[0].args)
        self.assertEqual(docker.call_args_list[-1].args, ("rm", "--volumes", container))

    def test_parity_detects_changes_and_extra_files(self):
        review.write(self.root / "backend/app/main.py", "current")
        review.write(self.root / "backend/app/tests/test.py", "ignored")
        review.write(self.root / "backend/app/__pycache__/main.pyc", "ignored")
        def copy(*args):
            target = Path(args[-1])
            review.write(target / "main.py", "current")
        with patch.object(review, "docker", side_effect=copy):
            check = review.check_parity(self.root, "container", "backend/app", "/app/backend/app", self.root)
        self.assertEqual(list(check["files"]), ["main.py"])
        def stale_copy(*args):
            copy(*args)
            review.write(Path(args[-1]) / "old.py", "stale code")
        with patch.object(review, "docker", side_effect=stale_copy), self.assertRaisesRegex(ValueError, "parity"):
            review.check_parity(self.root, "container", "backend/app", "/app/backend/app", self.root)

    def test_license_copy_selects_only_materials_and_rejects_traversal(self):
        def copy(*args, **kwargs):
            kwargs["stdout"].write(tar_bytes({"doc/lib/copyright": "license", "doc/private.env": "PRIVATE"}))
        with patch.object(review, "docker", side_effect=copy):
            result = review.image_licenses("container", "web", self.root / "out", self.root)
        self.assertEqual(len(result["copied"]), 4)
        self.assertFalse(any(path.name == "private.env" for path in (self.root / "out").rglob("*")))
        def unsafe(*args, **kwargs):
            kwargs["stdout"].write(tar_bytes({"../LICENSE": "escape"}))
        with patch.object(review, "docker", side_effect=unsafe), self.assertRaisesRegex(ValueError, "Unsafe"):
            review.image_licenses("container", "web", self.root / "unsafe", self.root)

    def test_license_copy_failures_are_not_silently_waived(self):
        with patch.object(review, "docker", side_effect=review.DockerFailure("cp", b"permission denied")), self.assertRaises(review.DockerFailure):
            review.image_licenses("container", "api", self.root / "out", self.root)

    def test_license_gap_is_recorded_but_core_license_absence_fails(self):
        def missing(*args, **kwargs):
            if args[0] == "cp":
                raise review.DockerFailure("cp", b"Could not find the file")
            return "[]"
        with patch.object(review, "docker", side_effect=missing):
            inventory = review.image_licenses("container", "redis", self.root / "out", self.root)
            self.assertEqual(len(inventory["unavailable"]), 4)
            self.assertEqual(inventory["copied"], [])
            with self.assertRaisesRegex(ValueError, "Required image license"):
                review.image_licenses("container", "api", self.root / "out", self.root)

    def test_failed_packaging_leaves_incomplete_marker_and_no_archive(self):
        with (patch.object(review, "inspect_images", return_value=self.manifest),
              patch.object(review, "stage_files", side_effect=ValueError("template changed")),
              self.assertRaisesRegex(ValueError, "template changed")):
            review.package(self.root, "candidate", API, WEB, self.report)
        self.assertTrue((self.root / "releases/candidate/INCOMPLETE").exists())
        self.assertFalse((self.root / "releases/candidate.tar").exists())

    def test_saved_archive_ids_and_tags_are_checked(self):
        path = self.root / "images.tar"
        files, manifest = saved_fixture([API, WEB])
        path.write_bytes(tar_bytes(files))
        review.verify_saved_images(path, manifest)
        entries = json.loads(files["manifest.json"])
        entries[0]["RepoTags"] = ["intelligent-vms-api:0.1.0"]
        files["manifest.json"] = json.dumps(entries)
        path.write_bytes(tar_bytes(files))
        with self.assertRaises(ValueError):
            review.verify_saved_images(path, manifest)

    def test_oci_index_identity_is_distinct_from_config(self):
        files, manifest = saved_fixture([API, WEB, *review.INFRA_IMAGES], oci=True)
        configs = json.loads(files["manifest.json"])
        self.assertNotEqual(manifest[0]["id"][7:], configs[0]["Config"].split("/")[-1])
        path = self.root / "images.tar"
        path.write_bytes(tar_bytes(files))
        with patch.object(Path, "read_bytes", side_effect=AssertionError("must not read entire tar")):
            review.verify_saved_images(path, manifest)

    def test_oci_rejects_changed_identity_tag_config_and_missing_metadata(self):
        original, manifest = saved_fixture([API, WEB], oci=True)
        for mutation in ("identity", "tag", "config", "corrupt_blob", "missing_blob", "missing_index", "duplicate"):
            files = dict(original)
            index = json.loads(files["index.json"])
            saved = json.loads(files["manifest.json"])
            if mutation == "identity":
                index["manifests"][0]["digest"] = IDS[0]
            elif mutation == "tag":
                index["manifests"][0]["annotations"]["io.containerd.image.name"] = "docker.io/wrong:tag"
            elif mutation == "config":
                saved[0]["Config"] = saved[1]["Config"]
            elif mutation == "duplicate":
                index["manifests"].append(index["manifests"][0])
            elif mutation == "corrupt_blob":
                files[saved[0]["Config"]] += " "
            elif mutation == "missing_blob":
                del files[saved[0]["Config"]]
            files["manifest.json"] = json.dumps(saved)
            files["index.json"] = json.dumps(index)
            if mutation == "missing_index":
                del files["index.json"]
            path = self.root / "images.tar"
            path.write_bytes(tar_bytes(files))
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                review.verify_saved_images(path, manifest)

    def test_oci_untagged_attestation_requires_verified_runtime_subject(self):
        original, manifest = saved_fixture([API, WEB, *review.INFRA_IMAGES], oci=True, attestation=True)
        path = self.root / "images.tar"
        path.write_bytes(tar_bytes(original))
        review.verify_saved_images(path, manifest)
        for mutation in ("unrelated", "annotation", "size", "type", "digest", "config", "layer"):
            files = dict(original)
            index = json.loads(files["index.json"])
            descriptor = index["manifests"][-1]
            document = json.loads(files["blobs/sha256/" + descriptor["digest"][7:]])
            if mutation == "unrelated":
                document["subject"]["digest"] = IDS[0]
                descriptor["annotations"]["io.containerd.manifest.subject"] = IDS[0]
            elif mutation == "annotation":
                descriptor["annotations"]["io.containerd.manifest.subject"] = IDS[0]
            elif mutation == "size":
                document["subject"]["size"] += 1
            elif mutation == "type":
                document["artifactType"] = "unexpected-artifact"
            elif mutation in {"config", "layer"}:
                target = document["config"] if mutation == "config" else document["layers"][0]
                files["blobs/sha256/" + target["digest"][7:]] += " "
            raw = json.dumps(document)
            descriptor["digest"] = "sha256:" + hashlib.sha256(raw.encode()).hexdigest()
            descriptor["size"] = len(raw.encode())
            files["blobs/sha256/" + descriptor["digest"][7:]] = raw + (" " if mutation == "digest" else "")
            files["index.json"] = json.dumps(index)
            path.write_bytes(tar_bytes(files))
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                review.verify_saved_images(path, manifest)

    def test_attestation_support_does_not_relax_runtime_platform_validation(self):
        for platform in ({"architecture": "arm64"}, {"os": "windows"}, {"architecture": None}):
            files, manifest = saved_fixture([API], oci=True, attestation=True, config_platform=platform)
            path = self.root / "images.tar"
            path.write_bytes(tar_bytes(files))
            with self.subTest(platform=platform), self.assertRaisesRegex(ValueError, "Saved config must target linux/amd64"):
                review.verify_saved_images(path, manifest)

    def test_streamed_checksums_and_mocked_end_to_end(self):
        files, self.manifest = saved_fixture([API, WEB, *review.INFRA_IMAGES], oci=True)
        self.report.write_text(json.dumps({"passed": True, "image_id": self.manifest[0]["id"],
                                           "web_image_id": self.manifest[1]["id"]}))
        calls = []
        def docker(*args, **kwargs):
            calls.append(args)
            if args[0] == "create":
                return "f" * 64
            if args[0] == "save":
                Path(args[2]).write_bytes(tar_bytes(files))
            return ""
        def stage(root, out, api, web, date):
            review.write(out / "INSTALL.md", review.LABEL)
        with (patch.object(review, "docker", side_effect=docker),
              patch.object(review, "inspect_images", return_value=self.manifest),
              patch.object(review, "stage_files", side_effect=stage),
              patch.object(review, "check_parity", return_value={"source": "frontend/dist", "files": {"index.html": "hash"}}) as parity,
              patch.object(review, "tree_hashes", return_value={"index.html": "hash"}),
              patch.object(review, "image_licenses", return_value={"copied": [], "unavailable": []}),
              patch.object(Path, "read_bytes", side_effect=AssertionError("must stream"))):
            archive = review.package(self.root, "candidate", API, WEB, self.report)
        self.assertEqual(parity.call_count, 5)
        self.assertEqual([args for args in calls if args[0] == "save"][0][3:], (API, WEB, *review.INFRA_IMAGES))
        self.assertTrue(all(args[0] in {"create", "rm", "save"} for args in calls))
        out = self.root / "releases/candidate"
        self.assertFalse((out / "INCOMPLETE").exists())
        self.assertNotIn("PRIVATE", (out / "VALIDATION.json").read_text())
        self.assertEqual((archive.parent / "candidate.tar.sha256").read_text().split()[0], review.digest(archive))
        for line in (out / "SHA256SUMS").read_text().splitlines():
            expected, relative = line.split("  ", 1)
            self.assertEqual(expected, review.digest(out / relative))
        with tarfile.open(archive) as tar:
            self.assertIn("candidate/SHA256SUMS", tar.getnames())

    def test_cli_requires_evidence_and_supports_output_alias(self):
        with patch.object(review, "package", return_value=self.root / "review.tar") as package, patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(review.main(["--api-image", API, "--web-image", WEB, "--acceptance-report", str(self.report), "--output", "review"]), 0)
        self.assertEqual(package.call_args.args[1], "review")
        with patch("sys.stderr", new_callable=io.StringIO), self.assertRaises(SystemExit):
            review.main(["--api-image", API])


if __name__ == "__main__":
    unittest.main()
