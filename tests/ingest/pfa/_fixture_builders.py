"""Synthetic text and paginated PDFs for the two Mit PFA views."""

from __future__ import annotations

from typing import TYPE_CHECKING

from reportlab.pdfgen.canvas import Canvas

if TYPE_CHECKING:
    from pathlib import Path

PRODUCTS = """Opsparingsoversigt
Din opsparing hos PFA.
Markedsrente
Pensionsordning 12345678
Opsparingsoversigt for
2025
Opsparing pr. 30.06.2025
1.152 kr.
Opsparing per produkt
Posteringer Opsparing til ratepension
Tidligste pensionsalder 62 år
Beløb 800,00 kr.
Posteringer Opsparing til livsvarig livspension
Tidligste pensionsalder 62 år
Beløb 352,00 kr.
Posteringer I alt
Beløb 1.152,01
kr.
Opsparing per koncept
Posteringer PFA Fleksibel
Beløb 1.152,01 kr.
Se opsparingsregnskab"""

SUMMARY = """Pensionstjek
Opsparingsregnskab
Pensionsordning 12345678 - Markedsrente
Opsparingsregnskab for
2025
Opsparing pr. 30.06.2025
1.170 kr.
Inkl. KundeKapital
Posteringer Samlet værdi af opsparing pr. 01.01.2025
Beløb 1.000,00 kr.
Posteringer Indbetaling
Beløb 120,00 kr.
Posteringer Arbejdsmarkedsbidrag
Beløb -10,00 kr.
Posteringer Betaling for forsikringer
Beløb -15,00 kr.
Posteringer Betaling for administration og service mv.
Beløb -5,00 kr.
Posteringer Øvrige poster
Beløb 2,00 kr.
Posteringer Afkast inkl. tilskrevet KundeKapital forrentning
Beløb 60,00 kr.
Posteringer Samlet værdi af opsparing pr. 30.06.2025
Beløb 1.151,99 kr.
Posteringer Ikke afregnet pensionsafkastskat
B12e.3løb45,67 kr.
Posteringer Endnu ikke tilskrevet rabat på investeringsomkostninger
Beløb 0,60 kr.
Forbehold"""


def portal_pdf(tmp_path: Path, content: str) -> Path:
    """Use the same filename for both views and split a posting at the page break."""
    path = tmp_path / "Opsparingsoversigt - Mit PFA.pdf"
    pdf = Canvas(str(path))
    y = 800
    for line in content.splitlines():
        if line.startswith(("B12e", "Beløb 352")):
            pdf.showPage()
            y = 800
        pdf.drawString(30, y, line)
        y -= 20
    pdf.save()
    return path
