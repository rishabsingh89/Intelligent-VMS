"""Exact-source approvals shared by API workers and recorder supervisors."""
import hashlib
import hmac
import ipaddress
import socket
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.engine import make_url

from backend.app.models.recordings import camera_source_approvals


def source_digest(secret, source):
    # Keyed digest avoids exposing credentials through offline dictionary attacks.
    return hmac.new(secret.encode(), source.encode(), hashlib.sha256).hexdigest()


def approvable_source(source, settings):
    from backend.app.services.rtsp import allowed_camera_url
    if not allowed_camera_url(source, ["0.0.0.0/0", "::/0"]):
        return False
    address = ipaddress.ip_address(urlsplit(source).hostname)
    if address.is_reserved or address in ipaddress.ip_network("0.0.0.0/8"):
        return False
    # Never grant exceptions into the application's Docker/control networks.
    blocked = settings.get("trusted_proxy_cidrs", [])
    try:
        if any(address in ipaddress.ip_network(net) for net in blocked):
            return False
        hosts = {"localhost", socket.gethostname()}
        database = settings.get("database_url")
        if database:
            hosts.add(make_url(database).host)
        for key in ("mediamtx_api_url", "mediamtx_rtsp_url", "redis_url"):
            hosts.add(urlsplit(settings.get(key, "")).hostname)
        for host in filter(None, hosts):
            try:
                if address == ipaddress.ip_address(host):
                    return False
            except ValueError:
                try:
                    if any(address == ipaddress.ip_address(result[4][0])
                           for result in socket.getaddrinfo(host, None)):
                        return False
                except socket.gaierror:
                    # Container service names may not exist on development hosts.
                    continue
    except (ValueError, TypeError):
        return False
    return True


def stored_source_allowed(engine, settings, camera_id, source):
    from backend.app.services.rtsp import allowed_camera_url
    if allowed_camera_url(source, settings.get("camera_networks", [])):
        return True
    if not approvable_source(source, settings):
        return False
    with engine.connect() as connection:
        return connection.execute(select(camera_source_approvals.c.camera_id).where(
            camera_source_approvals.c.camera_id == camera_id,
            camera_source_approvals.c.source_digest == source_digest(settings["session_secret"], source),
        )).first() is not None
