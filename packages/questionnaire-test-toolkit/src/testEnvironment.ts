/*
 * Copyright 2025 Commonwealth Scientific and Industrial Research
 * Organisation (CSIRO) ABN 41 687 119 230.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Helpers that make date-, timezone- and screen-dependent form behaviour repeatable. They patch
// globals directly rather than through a test runner, so they work under Vitest or Jest. Install
// them in a beforeEach and call `restore()` in the matching afterEach.

/**
 * Throws unless the process runs in `timeZone`, e.g. `'Australia/Sydney'`. Set the timezone with
 * the `TZ` environment variable when starting the test runner; this only checks it, because
 * libraries may have read the timezone before a test could change it.
 */
export function assertTimeZone(timeZone: string): void {
  const actual = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Compare canonical names: Intl reports an alias such as Etc/UTC as UTC.
  const expected = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  if (actual !== expected) {
    throw new Error(`Expected timezone ${timeZone} but the process runs in ${actual}. Set TZ.`);
  }
}

/**
 * Starts the `Date` clock at `now` (anything `new Date()` accepts) and lets it run forward with
 * real time. Only `Date` changes: timers stay real, so debounced store updates and Testing Library
 * waits keep working. `new Date()`, `Date.now()` and `Date()` all read the shifted clock;
 * `new Date(value)` and the other static methods are unchanged.
 *
 * Do not combine it with a test runner's fake `Date`.
 */
export function installClock(now: string | number | Date): { restore: () => void } {
  const RealDate = globalThis.Date;
  const start = new RealDate(now).getTime();
  if (Number.isNaN(start)) {
    throw new Error(`Invalid clock time: ${String(now)}`);
  }
  const offset = start - RealDate.now();
  const clockNow = () => RealDate.now() + offset;

  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(target, args.length === 0 ? [clockNow()] : args, newTarget);
    },
    apply() {
      return new RealDate(clockNow()).toString();
    },
    get(target, property, receiver) {
      return property === 'now' ? clockNow : Reflect.get(target, property, receiver);
    }
  });

  return {
    restore() {
      globalThis.Date = RealDate;
    }
  };
}

export interface Viewport {
  width: number;
  height: number;
}

/**
 * Sets the window size seen by `window.innerWidth`, `window.innerHeight` and `matchMedia`, which
 * the renderer uses to switch between tabs and accordions (`showTabbedFormAt`). `set` changes the
 * size and notifies media query listeners whose result changed, then fires `resize`.
 *
 * Supports `min-`/`max-` `width`/`height` in px, `all`, `screen`, `print`, `not`, `and`, comma
 * lists, and reports a fine pointer with hover and no reduced motion. Any other media query throws,
 * so a test never relies on an answer the helper made up. It does not lay out the page; `scrollTo`
 * does nothing.
 */
export function installViewport(initial: Viewport): {
  set: (next: Viewport) => void;
  restore: () => void;
} {
  let viewport = { ...initial };
  const lists: ViewportMediaQueryList[] = [];
  const saved = (['innerWidth', 'innerHeight', 'matchMedia', 'scrollTo'] as const).map(
    (key) => [key, Object.getOwnPropertyDescriptor(window, key)] as const
  );

  class ViewportMediaQueryList extends EventTarget implements MediaQueryList {
    readonly media: string;
    onchange: MediaQueryList['onchange'] = null;
    constructor(query: string) {
      super();
      this.media = query;
      // Throw for an unsupported query when it is created, not when it is first read.
      mediaMatches(query, viewport);
    }
    get matches() {
      return mediaMatches(this.media, viewport);
    }
    addListener(callback: Parameters<MediaQueryList['addListener']>[0]) {
      if (callback) this.addEventListener('change', callback as EventListener);
    }
    removeListener(callback: Parameters<MediaQueryList['removeListener']>[0]) {
      if (callback) this.removeEventListener('change', callback as EventListener);
    }
    notify() {
      const event = new Event('change');
      Object.defineProperties(event, {
        media: { value: this.media },
        matches: { value: this.matches }
      });
      this.dispatchEvent(event);
      this.onchange?.call(this, event as MediaQueryListEvent);
    }
  }

  Object.defineProperties(window, {
    innerWidth: { configurable: true, get: () => viewport.width },
    innerHeight: { configurable: true, get: () => viewport.height },
    scrollTo: { configurable: true, value: () => {} },
    matchMedia: {
      configurable: true,
      value: (query: string) => {
        const list = new ViewportMediaQueryList(query);
        lists.push(list);
        return list;
      }
    }
  });

  return {
    set(next) {
      const previous = lists.map((list) => list.matches);
      viewport = { ...next };
      lists.forEach((list, index) => {
        if (list.matches !== previous[index]) list.notify();
      });
      window.dispatchEvent(new Event('resize'));
    },
    restore() {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(window, key, descriptor);
        else Reflect.deleteProperty(window, key);
      }
    }
  };
}

const ALWAYS = [
  'all',
  'screen',
  '(pointer: fine)',
  '(hover: hover)',
  '(prefers-reduced-motion: no-preference)'
];
const NEVER = [
  'print',
  '(pointer: coarse)',
  '(pointer: none)',
  '(hover: none)',
  '(prefers-reduced-motion: reduce)'
];

function mediaMatches(query: string, viewport: Viewport): boolean {
  return (
    query
      .replace(/^@media\s*/, '')
      .split(',')
      // map before some/every so an unsupported part throws even when the result is already known.
      .map((alternative) => {
        let text = alternative.trim();
        const negate = text.startsWith('not ');
        if (negate) text = text.slice(4);
        const parts = text.split(/\s+and\s+/).map((part) => {
          if (ALWAYS.includes(part)) return true;
          if (NEVER.includes(part)) return false;
          const dimension = /^\((min|max)-(width|height):\s*(-?\d+(?:\.\d+)?)px\)$/.exec(part);
          if (!dimension) {
            throw new Error(`Unsupported media query in installViewport: ${query}`);
          }
          const current = dimension[2] === 'width' ? viewport.width : viewport.height;
          const limit = Number(dimension[3]);
          return dimension[1] === 'min' ? current >= limit : current <= limit;
        });
        const result = parts.every(Boolean);
        return negate ? !result : result;
      })
      .some(Boolean)
  );
}
