"""
How it works (short version)
----------------------------
An .rds file is R's own "serialization" format, usually compressed. Inside, a
data frame is a list of columns stored one after another, followed by its
attributes (the column names come at the very END). So the first time a file
is read we walk through it once to learn the column names and save them in a
small "<file>.columns.json" next to it. After that, one pass reads just the
columns we want and skips the rest.

Supports the column types a data frame normally has: numbers (double/integer),
text, logical (TRUE/FALSE), dates, and factors. Missing values become NaN/None.
"""

import bz2
import gzip
import io
import json
import lzma
import os
import struct

import numpy as np
import pandas as pd

# R's internal type codes (SEXPTYPE)
NILVALUE, SYMSXP, LISTSXP, CHARSXP, LGLSXP, INTSXP, REALSXP, STRSXP, VECSXP, EXTPTRSXP = \
    254, 1, 2, 9, 10, 13, 14, 16, 19, 22
REFSXP = 255
R_NA_INT = -2147483648


def _open(path):
    """Open the file, undoing whichever compression R used (xz, gzip, bzip2 or none)."""
    with open(path, 'rb') as f:
        magic = f.read(6)
    if magic.startswith(b'\xfd7zXZ'):
        raw = lzma.open(path)
    elif magic.startswith(b'\x1f\x8b'):
        raw = gzip.open(path)
    elif magic.startswith(b'BZh'):
        raw = bz2.open(path)
    else:
        raw = open(path, 'rb')
    return io.BufferedReader(raw, buffer_size=1 << 22)


class _Stream:
    """Reads R's binary (XDR, big-endian) serialization format."""

    def __init__(self, f):
        self.f = f
        self.refs = []

    def read(self, n):
        out = self.f.read(n)
        if len(out) != n:
            raise ValueError('Unexpected end of file: the .rds may be incomplete.')
        return out

    def int(self):
        return struct.unpack('>i', self.read(4))[0]

    def length(self):
        n = self.int()
        if n == -1:                       # "long vector": length stored as two ints
            hi, lo = self.int(), self.int()
            n = (hi << 32) + lo
        return n

    def skip(self, nbytes):
        while nbytes > 0:
            nbytes -= len(self.read(min(nbytes, 1 << 26)))

    def header(self):
        if self.read(2) != b'X\n':
            raise ValueError('Not a binary .rds file (or saved with ascii=TRUE).')
        version = self.int()
        self.int(); self.int()            # R version that wrote it, minimum version to read it
        if version == 3:
            self.read(self.int())         # native encoding, e.g. "UTF-8"

    # -- small objects (attributes): read into plain Python values ------------
    def item(self):
        flags = self.int()
        t = flags & 0xFF
        has_attr, has_tag = flags & (1 << 9), flags & (1 << 10)
        if t in (NILVALUE, 253, 242, 241, 251, 252, 250):
            return None
        if t == REFSXP:
            idx = flags >> 8
            return self.refs[(idx or self.int()) - 1]
        if t == SYMSXP:
            s = self.item()
            self.refs.append(s)
            return s
        if t == CHARSXP:
            n = self.int()
            return None if n == -1 else self.read(n).decode('utf-8', 'replace')
        if t == LISTSXP:                  # pairlist -> dict {tag: value}
            out = {}
            while True:
                if has_attr:
                    self.item()
                tag = self.item() if has_tag else None
                out[tag] = self.item()
                flags = self.int()
                t = flags & 0xFF
                has_attr, has_tag = flags & (1 << 9), flags & (1 << 10)
                if t == NILVALUE:
                    return out
        if t == EXTPTRSXP:                # data.table's internal pointer: skip it
            obj = {}
            self.refs.append(obj)
            self.item(); self.item()
            if has_attr:
                self.item()
            return obj
        if t in (STRSXP, INTSXP, LGLSXP, REALSXP, VECSXP):
            n = self.length()
            if t == STRSXP:
                v = [self.item() for _ in range(n)]
            elif t in (INTSXP, LGLSXP):
                v = np.frombuffer(self.read(4 * n), '>i4').tolist()
            elif t == REALSXP:
                v = np.frombuffer(self.read(8 * n), '>f8').tolist()
            else:
                v = [self.item() for _ in range(n)]
            if has_attr:
                self.item()
            return v
        raise ValueError(f'Unsupported R object type {t} in attributes.')

    # -- big columns -----------------------------------------------------------
    def column(self, keep):
        """Read one data-frame column. Returns (values or None if skipped, attributes)."""
        flags = self.int()
        t = flags & 0xFF
        has_attr = flags & (1 << 9)
        if t == 238:
            raise ValueError('This .rds uses a compact (ALTREP) column, which this reader '
                             'does not support. Ask for the Parquet version instead.')
        n = self.length()
        values = None
        if t == STRSXP:
            # Text: store as integer codes + list of unique strings (a pandas Categorical).
            lookup, codes = {}, (np.empty(n, np.int32) if keep else None)
            for i in range(n):
                self.int()                # each string's own flags
                size = self.int()
                if size == -1:            # NA
                    if keep:
                        codes[i] = -1
                    continue
                s = self.read(size)
                if keep:
                    c = lookup.get(s)
                    if c is None:
                        c = lookup[s] = len(lookup)
                    codes[i] = c
            if keep:
                cats = [s.decode('utf-8', 'replace') for s in lookup]
                values = ('str', codes, cats)
        elif t in (INTSXP, LGLSXP):
            if keep:
                values = ('lgl' if t == LGLSXP else 'int', np.frombuffer(self.read(4 * n), '>i4'))
            else:
                self.skip(4 * n)
        elif t == REALSXP:
            if keep:
                values = ('dbl', np.frombuffer(self.read(8 * n), '>f8'))
            else:
                self.skip(8 * n)
        else:
            raise ValueError(f'Unsupported column type {t}.')
        attrs = self.item() if has_attr else {}
        return values, (attrs or {})


def _to_pandas(values, attrs):
    """Turn raw column data + R attributes into a pandas column."""
    kind = values[0]
    cls = attrs.get('class') or []
    if kind == 'str':
        _, codes, cats = values
        # Sort the categories so codes are stable and readable
        order = np.argsort(cats)
        remap = np.empty(len(cats), np.int32)
        remap[order] = np.arange(len(cats), dtype=np.int32)
        codes = np.where(codes >= 0, remap[np.maximum(codes, 0)], -1)
        return pd.Categorical.from_codes(codes, categories=[cats[i] for i in order])
    data = values[1]
    if 'Date' in cls:                     # R Date = days since 1970-01-01
        days = data.astype(np.float64)
        days[(days == R_NA_INT) if kind != 'dbl' else np.isnan(days)] = np.nan
        out = pd.to_datetime(days, unit='D', origin='unix')
        return out.astype('datetime64[s]')
    if kind == 'dbl':
        return data.astype(np.float64)
    if 'factor' in cls:                   # R factor = integer codes + levels
        levels = attrs.get('levels') or []
        return pd.Categorical.from_codes(np.where(data == R_NA_INT, -1, data - 1), categories=levels)
    ints = data.astype(np.int32)
    mask = ints == R_NA_INT
    if kind == 'lgl':
        return pd.arrays.BooleanArray(ints.astype(bool), mask)
    return pd.arrays.IntegerArray(ints, mask)


def _names_cache_path(path):
    return path + '.columns.json'


def rds_column_names(path):
    """List the column names of a data frame saved in an .rds file."""
    cache = _names_cache_path(path)
    stamp = [os.path.getsize(path), int(os.path.getmtime(path))]
    if os.path.exists(cache):
        try:
            saved = json.load(open(cache))
            if saved.get('stamp') == stamp:
                return saved['names']
        except (OSError, ValueError, KeyError):
            pass
    print('First read of this file: scanning it once for column names (a few minutes)...')
    with _open(path) as f:
        s = _Stream(f)
        s.header()
        flags = s.int()
        if flags & 0xFF != VECSXP:
            raise ValueError('The .rds does not contain a data frame.')
        ncol = s.length()
        for _ in range(ncol):
            s.column(keep=False)
        names = s.item()['names']
    try:
        json.dump({'stamp': stamp, 'names': names}, open(cache, 'w'))
    except OSError:
        pass                              # read-only folder: just don't cache
    return names


def read_rds_columns(path, columns):
    """Read only `columns` from a data frame saved in an .rds file."""
    names = rds_column_names(path)
    missing = [c for c in columns if c not in names]
    if missing:
        raise KeyError(f'Columns not in {os.path.basename(path)}: {missing}')
    wanted = {names.index(c): c for c in columns}
    out = {}
    with _open(path) as f:
        s = _Stream(f)
        s.header()
        s.int()
        ncol = s.length()
        for i in range(ncol):
            values, attrs = s.column(keep=i in wanted)
            if values is not None:
                out[wanted[i]] = _to_pandas(values, attrs)
                print(f'  read {wanted[i]}')
    # Add columns one at a time and release each source array as we go.
    # pd.DataFrame({...all columns...}) would merge same-type columns into one
    # big block, briefly needing twice the memory (gigabytes for this dataset).
    n = len(next(iter(out.values())))
    df = pd.DataFrame(index=pd.RangeIndex(n))
    for c in columns:
        df[c] = out.pop(c)
    return df
