"""Render the app's existing typographic lambda mark into native icon sizes."""
from pathlib import Path
import json
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
FONT = Path('C:/Windows/Fonts/segoeuil.ttf')
GREEN = '#b7f387'
DARK = '#101619'

def glyph(image, height, fill=DARK):
    font = ImageFont.truetype(str(FONT), round(height))
    draw = ImageDraw.Draw(image)
    left, top, right, bottom = draw.textbbox((0, 0), 'λ', font=font)
    x = (image.width - (right - left)) / 2 - left
    y = (image.height - (bottom - top)) / 2 - top
    draw.text((x, y), 'λ', font=font, fill=fill)

def icon(size, foreground=False, round_icon=False):
    scale = 2
    width = size * scale
    mode = 'RGBA' if foreground or round_icon else 'RGB'
    canvas = Image.new(mode, (width, width), (0, 0, 0, 0) if mode == 'RGBA' else GREEN)
    if round_icon:
        ImageDraw.Draw(canvas).ellipse((0, 0, width - 1, width - 1), fill=GREEN)
    glyph(canvas, width * (0.53 if foreground else 0.82))
    return canvas.resize((size, size), Image.Resampling.LANCZOS)

def splash(width, height):
    canvas = Image.new('RGB', (width, height), DARK)
    mark_size = max(60, round(min(width, height) * 0.2))
    mark = icon(mark_size)
    canvas.paste(mark, ((width - mark_size) // 2, (height - mark_size) // 2))
    return canvas

resources = ROOT / 'android/app/src/main/res'
for density, size in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
    folder = resources / f'mipmap-{density}'
    folder.mkdir(parents=True, exist_ok=True)
    icon(size).save(folder / 'ic_launcher.png')
    icon(size, round_icon=True).save(folder / 'ic_launcher_round.png')
    icon(round(size * 108 / 48), foreground=True).save(folder / 'ic_launcher_foreground.png')
for file in resources.glob('drawable*/splash.png'):
    with Image.open(file) as old:
        width, height = old.size
    splash(width, height).save(file)
assets = ROOT / 'ios/App/App/Assets.xcassets'
icon(1024).save(assets / 'AppIcon.appiconset/AppIcon-512@2x.png')
for file in (assets / 'Splash.imageset').glob('*.png'):
    splash(2732, 2732).save(file)
branding = ROOT / 'resources'
branding.mkdir(exist_ok=True)
icon(1024).save(branding / 'icon.png')
(branding / 'icon.svg').write_text('''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#b7f387"/><text x="512" y="780" text-anchor="middle" font-family="Segoe UI Light, Segoe UI, sans-serif" font-size="840" font-weight="300" fill="#101619">λ</text></svg>''', encoding='utf-8')
print(json.dumps({'icon': str(branding / 'icon.png'), 'android_densities': 5, 'ios_icon_size': 1024}))
