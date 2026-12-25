// What the emulator check needs from adb.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export const APP = 'com.andirayka.videoprep';
export const DEVICE = process.env.DEVICE ?? process.env.ANDROID_SERIAL ?? 'emulator-5554';
const BIG = 64 * 1024 * 1024;

export const adb = (...args: string[]) =>
  execFileSync('adb', ['-s', DEVICE, ...args], { encoding: 'utf8', maxBuffer: BIG, stdio: ['ignore', 'pipe', 'pipe'] });
export const shell = (command: string) => adb('shell', command).trim();

export function screenshot(path: string) {
  writeFileSync(path, execFileSync('adb', ['-s', DEVICE, 'exec-out', 'screencap', '-p'], { maxBuffer: BIG }));
}

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

export type Node = {
  text: string; desc: string; id: string; enabled: boolean;
  left: number; top: number; right: number; bottom: number;
};

/** Everything on screen now. Empty while something animates; callers poll.
 * Android also lists what is scrolled out of sight, with its bottom above its top. A tap there hits something else. */
export function nodes(): Node[] {
  let xml = '';
  try {
    xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
  } catch {
    return [];
  }
  return [...xml.matchAll(/<node [^>]*?\/?>/g)].map(([tag]) => {
    const attr = (name: string) => unescape(tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? '');
    const [left, top, right, bottom] = [...attr('bounds').matchAll(/\d+/g)].map(Number);
    return {
      text: attr('text'), desc: attr('content-desc'), id: attr('resource-id'), enabled: attr('enabled') === 'true',
      left, top, right, bottom,
    };
  }).filter((node) => node.bottom > node.top);
}

export async function waitFor<T>(what: string, probe: () => T | undefined | null | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const found = probe();
      if (found) return found;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
    await sleep(300);
  }
}

export const byId = (id: string) => nodes().find((n) => n.id === id);
export const textOf = (id: string) => byId(id)?.text;
export const centre = (n: Node) => ({ x: Math.round((n.left + n.right) / 2), y: Math.round((n.top + n.bottom) / 2) });

/** True once a node is where it was at the last look. A page glides on after a swipe, and a tap would miss. */
function resting() {
  let last = '';
  return (node: Node) => {
    const here = `${node.left} ${node.top}`;
    const rests = here === last;
    last = here;
    return rests;
  };
}

/** Finds a node, scrolling down for it if needed. */
export async function find(id: string): Promise<Node> {
  let tries = 0;
  const rests = resting();
  return waitFor(`"${id}" on screen`, () => {
    const node = byId(id);
    if (!node && ++tries % 4 === 0) shell('input swipe 350 900 350 500 300');
    return node && rests(node) && node;
  });
}

export async function tap(id: string) {
  const rests = resting();
  const { x, y } = centre(await waitFor(`"${id}" to be enabled`, () => {
    const node = byId(id);
    return node?.enabled && rests(node) && node;
  }));
  shell(`input tap ${x} ${y}`);
}

export const title = () => textOf('title');
export const waitForTitle = (wanted: string, ms?: number) => waitFor(`the screen "${wanted}"`, () => title() === wanted, ms);
export const openApp = () => shell(`am start -W -n ${APP}/.MainActivity`);
export const pid = () => shell(`pidof ${APP} || true`);
