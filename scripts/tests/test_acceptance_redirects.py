"""Guard authenticated acceptance against redirects escaping the tested origin."""
from pathlib import Path
import unittest
from urllib.request import Request

from scripts.local_acceptance import SameOriginRedirect


class RedirectTests(unittest.TestCase):
    def redirect(self, destination):
        return SameOriginRedirect(18443).redirect_request(
            Request("https://localhost:18443/live/camera/index.m3u8"),
            None, 302, "Found", {}, destination,
        )

    def test_same_origin_allowed(self):
        destination = "https://localhost:18443/live/camera/"
        self.assertEqual(self.redirect(destination).full_url, destination)

    def test_external_origin_and_lost_port_blocked(self):
        for destination in (
            "https://localhost/live/camera/", "http://localhost:18443/live/camera/",
            "https://example.org:18443/live/camera/", "https://localhost:18444/live/camera/",
        ):
            with self.subTest(destination=destination), self.assertRaises(RuntimeError):
                self.redirect(destination)

    def test_tls_proxy_emits_relative_redirects(self):
        template = (Path(__file__).resolve().parents[2] /
                    "infrastructure/nginx/production.conf.template").read_text()
        tls_server = template.split("listen 443 ssl;", 1)[1]
        self.assertIn("absolute_redirect off;", tls_server)
        self.assertIn("server_tokens off;", tls_server)
        self.assertIn("ssl_session_tickets off;", tls_server)
        self.assertIn("proxy_redirect / /live/;", tls_server)
        self.assertIn("proxy_redirect / /live-webrtc/;", tls_server)
