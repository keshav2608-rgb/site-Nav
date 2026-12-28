import logging
import smtplib
import ssl
from email.message import EmailMessage

from app.core.config import config


def send_reset(recipient: str, token: str) -> None:
    message = EmailMessage()
    message["From"] = config.smtp_from
    message["To"] = recipient
    message["Subject"] = "Reset your SiteNav password"
    message.set_content(
        f"Open this link within 20 minutes to change your password. Ignore this message if you did not request a reset.\n\n{config.origin}/#reset={token}"
    )
    try:
        with smtplib.SMTP_SSL(
            config.smtp_host, config.smtp_port, context=ssl.create_default_context(), timeout=10
        ) as smtp:
            if config.smtp_username:
                smtp.login(config.smtp_username, config.smtp_password)
            smtp.send_message(message)
    except OSError:
        logging.getLogger("sitenav").warning("Recovery email delivery failed")
