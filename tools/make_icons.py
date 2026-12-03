# -*- coding: utf-8 -*-
"""
יוצר את האייקונים של אפליקציית הניהול.
הם נראים כמו האייקון של האתר (הלוגו "מהמטבח של איתי"), עם פס חום בתחתית שכתוב עליו "ניהול" -
כך שאפשר להבדיל ביניהם על המסך של הטלפון.

הרצה:  python tools/make_icons.py   (מתוך התיקייה kitchen-admin)
דרישות: Pillow, והקובץ tools/site-icon-source.png (עותק של האייקון של האתר).
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, features

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
SRC = Path(__file__).resolve().parent / "site-icon-source.png"

BROWN = (87, 43, 19)
CREAM = (251, 246, 239)
WORD = "ניהול"

# פונט עם עברית (קיים בכל מחשב Windows)
FONT = "C:/Windows/Fonts/arialbd.ttf"

base = Image.open(SRC).convert("RGB")


def visual(text):
    # בלי ספריית raqm, PIL מצייר משמאל לימין - לכן הופכים את האותיות העבריות בעצמנו
    return text if features.check("raqm") else text[::-1]


def make(size, ribbon_top, ribbon_bottom):
    """מצייר אייקון בגודל size. הפס החום תופס את השורות ribbon_top..ribbon_bottom (כשבר מהגובה)."""
    img = base.resize((size, size), Image.LANCZOS)
    d = ImageDraw.Draw(img)
    y0, y1 = int(size * ribbon_top), int(size * ribbon_bottom)
    d.rectangle([0, y0, size, y1], fill=BROWN)
    font = ImageFont.truetype(FONT, int((y1 - y0) * 0.62))
    text = visual(WORD)
    box = d.textbbox((0, 0), text, font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((size - w) / 2 - box[0], y0 + ((y1 - y0) - h) / 2 - box[1]), text, font=font, fill=CREAM)
    return img


def rounded(img):
    # פינות מעוגלות לאייקון הרגיל
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.size[0] - 1, img.size[1] - 1], radius=int(img.size[0] * 0.22), fill=255)
    out = Image.new("RGBA", img.size, (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


for size in (192, 512):
    rounded(make(size, 0.74, 0.92)).save(OUT / f"icon-{size}.png")
    # "maskable": הטלפון חותך את השוליים בעצמו, אז הפס עולה קצת למעלה כדי להישאר בתוך האזור הבטוח
    make(size, 0.75, 0.90).save(OUT / f"icon-maskable-{size}.png")
# לאייפון: ריבוע מלא (אייפון מעגל פינות לבד)
make(180, 0.74, 0.92).save(OUT / "apple-touch-icon.png")
print("האייקונים נוצרו בתיקייה:", OUT)
