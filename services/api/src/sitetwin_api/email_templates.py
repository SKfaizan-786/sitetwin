from html import escape

BADGE_COLORS = {
    "P1": ("#FDE8E7", "#A12325"),
    "P2": ("#FCEBC9", "#755106"),
    "P3": ("#E1EFDF", "#245735"),
}


def branded_email(
    title: str,
    message: str,
    url: str,
    action: str = "Open SiteTwin",
    *,
    rows: tuple[tuple[str, str], ...] = (),
    badge: str | None = None,
) -> str:
    pill = ""
    if badge:
        background, color = BADGE_COLORS.get(badge, ("#E8EEE9", "#31523F"))
        pill = (
            f'<span style="display:inline-block;padding:4px 12px;border-radius:20px;'
            f'background:{background};color:{color};font-weight:bold">{escape(badge)}</span>'
        )
    details = ""
    if rows:
        details = '<table style="width:100%;border-collapse:collapse;font-size:15px">'
        for label, value in rows:
            details += (
                '<tr><th scope="row" style="text-align:left;vertical-align:top;padding:8px 12px 8px 0;'
                f'border-bottom:1px solid #E1E5D9;color:#496052">{escape(label)}</th>'
                '<td style="vertical-align:top;padding:8px 0;border-bottom:1px solid #E1E5D9;'
                f'overflow-wrap:anywhere">{escape(value)}</td></tr>'
            )
        details += "</table>"
    copy = "<br>".join(escape(line) for line in message.splitlines())
    return f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)}</title></head>
<body style="margin:0;background:#EEEFE8;color:#142F24;font:16px Arial,sans-serif">
<table role="presentation" style="width:100%;border-collapse:collapse"><tr><td style="padding:20px 12px">
<table role="presentation" align="center" style="width:100%;max-width:600px;border-collapse:collapse">
<tr><td style="padding:18px 24px;background:#142F24;color:#FBFAF3;font-weight:bold">
SiteTwin · Facility Operations</td></tr>
<tr><td style="padding:24px;background:#FBFAF3">
{pill}
<h1 style="margin:12px 0;font-size:24px;line-height:1.25">{escape(title)}</h1>
<p style="margin:0 0 16px;line-height:1.5">{copy}</p>
{details}
<p style="margin:24px 0 0"><a href="{escape(url)}"
style="display:inline-block;padding:12px 18px;border-radius:6px;background:#28563C;color:#FFFFFF;
font-weight:bold;text-decoration:none">{escape(action)}</a></p>
</td></tr>
<tr><td style="padding:16px 24px;color:#496052;font-size:13px">Sent by SiteTwin Facility Operations.</td></tr>
</table></td></tr></table>
</body></html>"""
