"""Read-only visual checks for the Relay CLI. Output files live in a fresh run directory."""
import json
import sys
from pathlib import Path


def load_rgba(path):
    from PIL import Image
    if path.suffix.lower() == '.psd':
        from psd_tools import PSDImage
        psd = PSDImage.open(path)
        if not psd.has_preview():
            raise ValueError('PSD has no saved composite. Supply a Photoshop PNG reference.')
        return psd.topil().convert('RGBA')
    with Image.open(path) as image:
        return image.convert('RGBA')


def compare(left, right, out):
    from PIL import Image, ImageChops, ImageStat
    a, b = load_rgba(left), load_rgba(right)
    width, height = max(a.width, b.width), max(a.height, b.height)
    if width * height > 32_000_000:
        raise ValueError('Compare smaller regions (maximum 32 megapixels).')
    def aligned(image):
        canvas = Image.new('RGBA', (width, height))
        canvas.paste(image, (0, 0))
        return canvas
    first, second = aligned(a), aligned(b)
    def flatten(image, background):
        return Image.alpha_composite(Image.new('RGBA', image.size, background), image).convert('RGB')
    # Compare on both backgrounds to detect alpha changes without counting transparent RGB noise.
    delta = ImageChops.lighter(*(ImageChops.difference(flatten(first, bg), flatten(second, bg))
                                 for bg in ('white', 'black')))
    red, green, blue = delta.split()
    peak = ImageChops.lighter(red, ImageChops.lighter(green, blue))
    changed = width * height - peak.histogram()[0]
    diff = out / 'difference.png'
    delta.save(diff)
    panel = Image.new('RGB', (width * 3, height), 'white')
    panel.paste(first, (0, 0), first)
    panel.paste(second, (width, 0), second)
    panel.paste(delta, (width * 2, 0))
    panel.save(out / 'comparison.png')
    return {'leftSize': a.size, 'rightSize': b.size, 'sameSize': a.size == b.size,
            'identical': a.size == b.size and not changed, 'changedPixels': changed,
            'changedPixelRatio': changed / (width * height), 'changedBounds': peak.getbbox(),
            'meanChannelError': sum(ImageStat.Stat(delta).mean) / 3,
            'differencePath': str(diff), 'comparisonPath': str(out / 'comparison.png')}


if __name__ == '__main__':
    if sys.argv[1] == 'probe':
        import importlib.metadata
        import importlib.util
        versions = {}
        for name in ('Pillow', 'psd-tools'):
            try:
                versions[name] = importlib.metadata.version(name)
            except importlib.metadata.PackageNotFoundError:
                versions[name] = None
        report = {'version': sys.version.split()[0], 'executable': sys.executable, 'packages': versions,
                  'win32com': importlib.util.find_spec('win32com') is not None}
    else:
        report = compare(*(Path(arg) for arg in sys.argv[1:]))
    print(json.dumps(report))
