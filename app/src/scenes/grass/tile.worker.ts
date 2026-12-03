/// <reference lib="webworker" />
import { grassTile } from './tile';

/** Grass (ADR 0029): the grass tile, rasterised off the main thread (about half a second at 2x). */
export type TileIn = { R: number };

self.onmessage = (event: MessageEvent<TileIn>) => {
  const data = grassTile(event.data.R);
  self.postMessage(data, [data.buffer]);
};
