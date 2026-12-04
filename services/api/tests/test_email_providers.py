import logging
from unittest.mock import MagicMock

import httpx
import pytest
from test_account_recovery import settings_for

from sitetwin_api import notifications

RECIPIENT = "recipient@example.net"
SUBJECT = "Synthetic test"
TEXT = "Synthetic email content"


@pytest.mark.parametrize("port", [465, 587])
async def test_explicit_smtp_uses_tls_and_authentication(tmp_path, monkeypatch, port):
    smtp = MagicMock()
    ssl_factory, starttls_factory = MagicMock(), MagicMock()
    factory = ssl_factory if port == 465 else starttls_factory
    factory.return_value.__enter__.return_value = smtp
    monkeypatch.setattr(notifications.smtplib, "SMTP_SSL", ssl_factory)
    monkeypatch.setattr(notifications.smtplib, "SMTP", starttls_factory)
    settings = settings_for(
        tmp_path,
        email_provider="smtp",
        smtp_host="smtp.example.com",
        smtp_port=port,
        smtp_user="send@example.com",
        smtp_password="synthetic-app-password",
        smtp_from_email="send@example.com",
        resend_api_key="unused-test-key",
        resend_from_email="resend@example.com",
    )
    notifier = notifications.EmailNotifier(settings)
    assert await notifier.send(RECIPIENT, SUBJECT, TEXT, "synthetic-id") == "accepted"
    assert factory.call_args.args == ("smtp.example.com", port)
    assert not (starttls_factory if port == 465 else ssl_factory).called
    assert smtp.starttls.called == (port == 587)
    smtp.login.assert_called_once_with("send@example.com", "synthetic-app-password")
    message = smtp.send_message.call_args.args[0]
    assert (message["From"], message["To"], message["Subject"]) == (
        "send@example.com",
        RECIPIENT,
        SUBJECT,
    )
    assert message.get_content().strip() == TEXT


@pytest.mark.parametrize(
    ("provider", "resend_status", "outcome", "calls"),
    [
        ("resend", 200, "accepted", ["resend"]),
        ("resend", 503, "failed", ["resend"]),
        ("auto", 200, "accepted", ["resend"]),
        ("auto", 503, "accepted", ["resend", "smtp"]),
        ("auto", None, "accepted", ["smtp"]),
        ("dry_run", 200, "dry_run", []),
    ],
)
async def test_provider_selection_and_fallback(
    tmp_path, monkeypatch, provider, resend_status, outcome, calls
):
    actual = []
    settings = settings_for(
        tmp_path,
        email_provider=provider,
        resend_from_email="resend@example.com",
        resend_api_key="synthetic-resend-key" if resend_status else None,
        smtp_host="smtp.example.com",
        smtp_from_email="smtp@example.com",
    )

    def resend(request):
        actual.append("resend")
        assert request.headers["idempotency-key"] == "synthetic-id"
        return httpx.Response(resend_status or 500)

    def smtp(*_args):
        actual.append("smtp")

    notifier = notifications.EmailNotifier(
        settings, transport=httpx.MockTransport(resend)
    )
    monkeypatch.setattr(notifier, "_send_smtp", smtp)
    assert await notifier.send(RECIPIENT, SUBJECT, TEXT, "synthetic-id") == outcome
    assert actual == calls


async def test_sensitive_dry_run_logs_without_content(tmp_path, caplog):
    settings = settings_for(tmp_path)
    notifier = notifications.EmailNotifier(settings)
    with caplog.at_level(logging.INFO):
        assert (
            await notifier.send(RECIPIENT, SUBJECT, TEXT, "secret-key", sensitive=True)
            == "dry_run"
        )
    assert "Account email dry run" in caplog.text
    assert all(
        secret not in caplog.text for secret in (RECIPIENT, SUBJECT, TEXT, "secret-key")
    )
    assert not notifier.dry_run
