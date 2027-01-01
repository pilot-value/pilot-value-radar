#!/usr/bin/env python3
"""clouds.py -- one picture of the world's clouds per UTC hour, for the 3D map of PAY RADAR.

Source: NOAA GMGSI long-wave infrared (hourly composite of the geostationary satellites, about 8 km, public domain,
https://registry.opendata.aws/noaa-gmgsi/). Clouds are colder than the ground below them: the clear-sky temperature of a
place is the warmest it was at the same hour in the days before, and the difference gives how much cloud there is and how
high its top is (6.5 K per km). Finer shapes than 8 km are not in this data.

  python3 clouds.py --day 2026-12-30 --out site/2026-12-30/clouds [--hours 12,13] [--back 3] [--cache dir]

Output: HH.webp, a Web Mercator square (+-85.05 deg). Red = cloud amount, green = cloud-top height (0-16 km).
Hours that NOAA has not published are left out."""
import argparse, datetime as dt, os, re, sys, tempfile, urllib.request
from concurrent.futures import ProcessPoolExecutor
import h5py, numpy as np
from PIL import Image

B = 'https://noaa-gmgsi-pds.s3.amazonaws.com/'
SIZE = 3072


def get(url, n=3):
    for i in range(n):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            if i == n - 1:
                raise e


def temp(day, h, cache):
    """Brightness temperature (K) of that hour, or None."""
    p = f'GMGSI_LW/{day:%Y/%m/%d}/{h:02d}/'
    f = os.path.join(cache, f'{day:%Y%m%d}{h:02d}.nc')
    if not os.path.exists(f):
        k = re.findall(r'<Key>([^<]+\.nc)</Key>', get(f'{B}?list-type=2&prefix={p}').decode())
        if not k:
            return None
        with open(f, 'wb') as o:
            o.write(get(B + k[0]))
    with h5py.File(f) as q:
        d = q['data'][0].astype(np.float32)
        lat, lon = q['lat'][:, 0], q['lon'][0]
    d[d < 0] = np.nan
    return np.where(d > 176, 418 - d, 330 - d / 2), lat, lon


def box(a, k):
    a = np.nan_to_num(a, nan=float(np.nanmean(a)))
    n = 2 * k + 1
    for ax in (0, 1):
        p = [(0, 0), (0, 0)]
        p[ax] = (k + 1, k)
        c = np.cumsum(np.pad(a, p, mode='edge' if ax == 0 else 'wrap').astype(np.float64), axis=ax)
        a = ((np.take(c, range(n, c.shape[ax]), ax) - np.take(c, range(0, c.shape[ax] - n), ax)) / n).astype(np.float32)
    return a


def one(a):
    day, h, back, out, cache = a
    try:
        t = temp(day, h, cache)
        if t is None:
            return h, 'no data'
        now, lat, lon = t
        bg = now.copy()
        for i in range(1, back + 1):
            q = temp(day - dt.timedelta(days=i), h, cache)
            if q is not None:
                bg = np.fmax(bg, q[0])
        # where it was cloudy every day, lean on the warm side of the surroundings (about 400 km)
        bg = np.maximum(bg, box(np.maximum(bg, box(bg, 25)), 12) - 2)
        d = np.clip(np.nan_to_num(bg - now), 0, 110)
        cov = np.clip((d - 3.5) / 15, 0, 1)
        cov = cov * cov * (3 - 2 * cov)
        top = box(np.clip(d / 6.5, 0, 16), 1)
        y = (np.arange(SIZE) + .5) / SIZE
        la = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * y))))
        lo = (np.arange(SIZE) + .5) / SIZE * 360 - 180
        r = -int(np.argmin(lon))
        lon = np.roll(lon, r)
        i = np.interp(la, lat[::-1], np.arange(len(lat))[::-1])
        j = np.interp(lo, lon, np.arange(len(lon)))
        i0 = np.clip(np.floor(i).astype(int), 0, len(lat) - 2)
        j0 = np.clip(np.floor(j).astype(int), 0, len(lon) - 2)
        fi, fj = (i - i0)[:, None], (j - j0)[None]

        def rs(a):
            a = np.roll(a, r, 1)
            return (a[i0][:, j0] * (1 - fj) + a[i0][:, j0 + 1] * fj) * (1 - fi) + (a[i0 + 1][:, j0] * (1 - fj) + a[i0 + 1][:, j0 + 1] * fj) * fi
        edge = np.clip((72 - np.abs(la)) / 6, 0, 1)[:, None]
        im = np.zeros((SIZE, SIZE, 3), np.uint8)
        im[..., 0] = np.clip(rs(cov) * edge * 255, 0, 255)
        im[..., 1] = np.clip(rs(top) / 16 * 255, 0, 255)
        share = float((im[..., 0] > 76).mean())
        if not .08 < share < .75:  # a broken composite must not cover the map
            return h, f'odd amount of cloud {share:.2f}, left out'
        f = os.path.join(out, f'{h:02d}.webp')
        Image.fromarray(im).save(f, quality=80, method=4)
        return h, f'{os.path.getsize(f) / 1e6:.2f} MB, cloud {share:.2f}'
    except Exception as e:  # noqa: BLE001
        return h, f'failed: {e!r}'[:160]


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--day', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--hours', default=','.join(map(str, range(24))))
    p.add_argument('--back', type=int, default=3)
    p.add_argument('--cache', default='')
    p.add_argument('--jobs', type=int, default=3)
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    c = a.cache or tempfile.mkdtemp()
    os.makedirs(c, exist_ok=True)
    D = dt.date.fromisoformat(a.day)
    with ProcessPoolExecutor(a.jobs) as e:
        R = list(e.map(one, [(D, int(h), a.back, a.out, c) for h in a.hours.split(',')]))
    for h, m in R:
        print(f'{h:02d} {m}')
    ok = sum('MB' in m for _, m in R)
    print(f'{ok} of {len(R)} hours')
    sys.exit(0 if ok else 1)
