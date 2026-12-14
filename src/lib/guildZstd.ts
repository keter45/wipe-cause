// Compressão e descompressão Zstandard para as análises e replays da guilda
// (docs/designs/guild-compact-storage.md): o visitante carrega só o decoder JS (~3 KB gzip);
// o compressor WASM só é baixado sob demanda quando alguém publica.

import { decompress as fzstdDecompress } from 'fzstd';

/** Magic bytes de qualquer frame Zstandard (`0xFD2FB528` little-endian). */
export const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const;

export function isZstd(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
}

/** Descomprime um frame Zstandard no navegador (síncrono, JS puro). */
export function decompressZstd(bytes: Uint8Array): Uint8Array {
  return fzstdDecompress(bytes);
}

type ZstdWasm = typeof import('@bokuweb/zstd-wasm');
let compressorReady: Promise<ZstdWasm> | null = null;

function loadCompressor(): Promise<ZstdWasm> {
  if (!compressorReady) {
    compressorReady = import('@bokuweb/zstd-wasm')
      .then(async (mod) => {
        await mod.init();
        return mod;
      })
      .catch((err) => {
        compressorReady = null;
        throw err;
      });
  }
  return compressorReady;
}

/** Comprime em Zstandard (carrega o WASM sob demanda e reutiliza na sessão). */
export async function compressZstd(bytes: Uint8Array, level = 9): Promise<Uint8Array> {
  const mod = await loadCompressor();
  return mod.compress(bytes, level);
}
