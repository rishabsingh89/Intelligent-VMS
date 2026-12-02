# Security Review — Intelligent-VMS 0.1.0-rc3 (2026-11-27)

**Status: Engineering hardening implemented; full penetration testing, container CVE scan, and clean-install audit remain release gates.**

## Review update (2026-12-02)

**Latest evidence:** [production hardening and deployment verification](PRODUCTION_READINESS.md)
at application revision `abd202c`. Final API scan: 4 High / 0 Critical (expat and
speex); final web scan: zero High/Critical. PostgreSQL retains 34 base-layer Go
findings associated with removed `gosu`; runtime absence and `su-exec` replacement
were verified. The older counts below are historical, not the current image scan.
Package audits and hosted CI passed. Container findings and physical deployment
qualification remain explicit release blockers.

Server handoff additionally scans PostgreSQL, Redis and MediaMTX. Patched infrastructure images apply available Alpine updates. PostgreSQL's sole privilege-switch call now uses the distribution's `su-exec`; the old Go-based `gosu` binary is removed. This follows the upstream [su-exec execution model](https://github.com/ncopa/su-exec); fresh initialization and persistent-volume recreation are covered by `scripts/tests/test-postgres-storage.ps1`. Current scan results are recorded separately in the server handoff evidence, without claiming that all vulnerabilities are resolved.

Latest [server handoff evidence](release-evidence/server-handoff-2026-12-02.json): API 99 High/Critical, web 1, PostgreSQL 35 raw, Redis 0 and MediaMTX 0. Redis improved from 7 and PostgreSQL from 42. PostgreSQL's 34 Go findings still identify a removed base-layer binary; runtime absence is proven, but an independent scan/applicability decision remains open. The remaining musl finding is still reported for PostgreSQL and web. No scanner finding has been silently suppressed. Optional AI and Valkey are outside this portable package and scan scope.

Available OS updates removed two API and four web High/Critical findings. Docker Scout 1.28.0 still reports **99 API findings (4 Critical, 95 High) and one web High finding**. Production security approval remains pending. API findings have no fixed version listed for the current Debian branch; the web musl fix listed by Scout is newer than the package offered by the configured Alpine repository. See [exact image IDs and scan evidence](release-evidence/production-review-2026-12-02.json).

New regression tests cover null/blank account updates, export concurrency through response completion, disconnect cleanup and low temporary-disk rejection. Live HTTPS authentication, secure cookies, protected downloads, logout and revocation passed with an isolated temporary account that was then removed. See [the current test report](TEST_REPORT.md).

Only API and web images were scanned in this run. Remaining findings require remediation or documented applicability review; no blanket exemption was applied.

## Controls Implemented & Verified

- **Strict Camera Source Allowlist (SSRF Mitigation):** `allowed_camera_url` denies empty CIDRs, DNS hostnames (prevents DNS rebinding), loopback, link-local, multicast, unspecified, and IPv4-mapped IPv6 addresses. Rejected URLs containing credentials are omitted from API errors (`400` / `422`).
- **RTSP Packet Origin Filtering:** Both FFmpeg recorder (`services/recording_engine/rtsp_recorder.py`) and PyAV AI sampler (`services/ai_engine/worker.py`) pass `-rtsp_flags filter_src` to reject RTP packets from non-negotiated peer IPs. *Note: MediaMTX still requires firewall-level outbound egress restriction on `egress` network (`iptables`/VLAN isolation) so compromised cameras cannot return cross-subnet RTSP 302 redirects.*
- **Encrypted Source Credentials:** Camera URLs and substreams are Fernet-encrypted (`cryptography`, SHA-256 derived key from `VMS_SESSION_SECRET`) and never returned in API responses or logs.
- **Session, RBAC & CSRF Hardening:** Argon2id password hashes (`argon2-cffi`), HttpOnly/Secure/SameSite=Strict signed session cookies backed by revocable `user_sessions` DB rows, `X-VMS-Request: 1` write-header protection, Redis-backed (or Valkey) shared `LoginLimiter`, and RBAC permission enforcement across every route including `PUT /api/videos/{id}/protection`.
- **Authenticated Stream Access:** Nginx `/live/` and `/live-webrtc/` subrequests validate session cookies, `camera.read` permission, running status, and admission guard via `/api/stream-access`. Direct MediaMTX API (`9997`) and Redis (`6379`) ports are isolated on internal Docker network `control`.
- **Nginx Upload Proxy Removal:** Obsolete unbuffered `/api/videos` 3600s upload proxy block removed from `infrastructure/nginx/production.conf.template`; global `client_max_body_size 1m` applies.
- **Non-Root Container Privileges:** Containers drop root (`recorder` uid 10001, `aiworker` uid 10002) and set `no-new-privileges:true` with bounded memory/CPU/PIDs/log rotation.
- **Audit Trail:** Login success/failure, logout, user/password changes, alert acknowledgements, recording legal-hold protection (`recording_protected`/`recording_unprotected`), low-disk warnings (`storage_low_disk_warning`), and automatic retention deletions (`storage_retention_cleanup`) are persisted to `audit_logs`.

## Open Security Release Gates

- [ ] Network firewall / VLAN egress restriction verification against RTSP HTTP/302 redirect bypasses in live MediaMTX environment.
- [ ] Container & OS package vulnerability scan (Trivy / Grype) after rebuilding `0.1.0-rc3` images on production server.
- [ ] Scoped internal service credentials between MediaMTX & FFmpeg recorder (replace shared `vms-media` reader where needed).
- [ ] Unattended boot, secret backup/rotation, and DB backup/restore failover drills (`scripts/backup_restore.ps1`).
