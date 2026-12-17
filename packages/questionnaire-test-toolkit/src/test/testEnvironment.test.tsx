import { afterEach, describe, expect, test, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { Questionnaire } from 'fhir/r4';
import {
  assertTimeZone,
  BehavioralTestWrapper,
  getInputText,
  installClock,
  installViewport
} from '@aehrc/questionnaire-test-toolkit';
import { rendererConfigStore } from '@aehrc/smart-forms-renderer';
import { questionnaire as tabbedQuestionnaire } from './fixtures/questionnaire';

const NOW = '2026-08-17T12:00:00+10:00';
const restoreAfterTest: (() => void)[] = [];
afterEach(() => {
  restoreAfterTest
    .splice(0)
    .reverse()
    .forEach((restore) => restore());
});
function clock(now: string) {
  restoreAfterTest.push(installClock(now).restore);
}
function viewport(width: number) {
  const installed = installViewport({ width, height: 900 });
  restoreAfterTest.push(installed.restore);
  return installed;
}

describe('assertTimeZone', () => {
  test('passes for the process timezone and names both zones otherwise', () => {
    // npm test runs with TZ=Australia/Sydney.
    expect(() => assertTimeZone('Australia/Sydney')).not.toThrow();
    expect(() => assertTimeZone('UTC')).toThrow(
      'Expected timezone UTC but the process runs in Australia/Sydney. Set TZ.'
    );
  });

  test('accepts another name for the same timezone', () => {
    expect(() => assertTimeZone('Australia/NSW')).not.toThrow();
  });
});

describe('installClock', () => {
  test('starts Date at the given time and lets it run with real time', async () => {
    const start = new Date(NOW).getTime();
    clock(NOW);

    expect(Date.now() - start).toBeGreaterThanOrEqual(0);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(new Date().getFullYear()).toBe(2026);
    expect(Date()).toContain('Aug 17 2026');

    const before = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(Date.now() - before).toBeGreaterThanOrEqual(25);
  });

  test('leaves dates built from a value and the other statics unchanged', () => {
    clock(NOW);

    const fixed = new Date('2000-01-02T00:00:00Z');
    expect(fixed.toISOString()).toBe('2000-01-02T00:00:00.000Z');
    expect(fixed).toBeInstanceOf(Date);
    expect(new Date()).toBeInstanceOf(Date);
    expect(Date.UTC(2000, 0, 2)).toBe(fixed.getTime());
    expect(Date.parse('2000-01-02T00:00:00Z')).toBe(fixed.getTime());
  });

  test('restore puts the real Date back', () => {
    const RealDate = Date;
    const { restore } = installClock('1999-01-01T00:00:00Z');
    expect(new Date().getFullYear()).toBe(1999);
    restore();

    expect(Date).toBe(RealDate);
    expect(new Date().getFullYear()).toBeGreaterThan(2020);
  });

  test('rejects a time Date cannot parse', () => {
    expect(() => installClock('not a date')).toThrow('Invalid clock time: not a date');
  });

  test("the renderer's today() reads the clock", async () => {
    clock(NOW);
    const todayQuestionnaire: Questionnaire = {
      resourceType: 'Questionnaire',
      id: 'toolkit-today',
      status: 'draft',
      item: [
        // The renderer skips calculated expressions while the response is empty.
        { linkId: 'name', text: 'Name', type: 'string', initial: [{ valueString: 'Ann' }] },
        {
          linkId: 'today',
          text: 'Today',
          type: 'string',
          extension: [
            {
              url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
              valueExpression: { language: 'text/fhirpath', expression: 'today().toString()' }
            }
          ]
        }
      ]
    };

    const { container } = render(<BehavioralTestWrapper questionnaire={todayQuestionnaire} />);

    await waitFor(async () => {
      expect(await getInputText(container, 'Today')).toBe('2026-08-17');
    });
  });
});

describe('installViewport', () => {
  test('answers width and height media queries for the set size', () => {
    viewport(1280);

    expect(window.innerWidth).toBe(1280);
    expect(window.innerHeight).toBe(900);
    expect(window.matchMedia('(min-width:900px)').matches).toBe(true);
    expect(window.matchMedia('@media (max-width: 899.95px)').matches).toBe(false);
    expect(
      window.matchMedia('screen and (min-width:600px) and (max-width:1199.95px)').matches
    ).toBe(false);
    expect(window.matchMedia('print, (min-height:800px)').matches).toBe(true);
    expect(window.matchMedia('not print').matches).toBe(true);
    expect(window.matchMedia('(pointer: fine)').matches).toBe(true);
    // MUI's theme.breakpoints.down('xs')
    expect(window.matchMedia('@media (max-width:-0.05px)').matches).toBe(false);
  });

  test('set notifies listeners whose result changed, then fires resize', () => {
    const installed = viewport(1280);
    const wide = window.matchMedia('(min-width:900px)');
    const tall = window.matchMedia('(min-height:800px)');
    const wideListener = vi.fn();
    const tallListener = vi.fn();
    const resize = vi.fn();
    wide.addEventListener('change', wideListener);
    tall.addEventListener('change', tallListener);
    window.addEventListener('resize', resize);

    installed.set({ width: 600, height: 900 });
    window.removeEventListener('resize', resize);

    expect(wideListener).toHaveBeenCalledTimes(1);
    expect(wideListener.mock.calls[0][0]).toMatchObject({
      matches: false,
      media: '(min-width:900px)'
    });
    expect(tallListener).not.toHaveBeenCalled();
    expect(resize).toHaveBeenCalledTimes(1);
    expect(window.innerWidth).toBe(600);
  });

  test('min- and max- limits include the boundary width', () => {
    const installed = viewport(900);
    const wide = window.matchMedia('(min-width:900px)');
    const listener = vi.fn();
    wide.addEventListener('change', listener);

    expect(wide.matches).toBe(true);
    installed.set({ width: 899, height: 900 });
    expect(wide.matches).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    installed.set({ width: 600, height: 900 });
    expect(window.matchMedia('(min-width:600px) and (max-width:899.95px)').matches).toBe(true);
    installed.set({ width: 599, height: 900 });
    expect(window.matchMedia('(min-width:600px) and (max-width:899.95px)').matches).toBe(false);
  });

  test('restoring a nested viewport brings back the outer one', () => {
    viewport(1280);
    const inner = installViewport({ width: 600, height: 900 });
    expect(window.innerWidth).toBe(600);

    inner.restore();

    expect(window.innerWidth).toBe(1280);
    expect(window.matchMedia('(min-width:900px)').matches).toBe(true);
  });

  test('throws for a media query it cannot answer, even after a part that does not match', () => {
    viewport(1280);

    expect(() => window.matchMedia('(orientation: landscape)')).toThrow(
      'Unsupported media query in installViewport: (orientation: landscape)'
    );
    expect(() => window.matchMedia('print and (orientation: landscape)')).toThrow();
  });

  test('restore removes what it added', () => {
    const hadMatchMedia = 'matchMedia' in window;
    const { restore } = installViewport({ width: 320, height: 640 });
    restore();

    expect('matchMedia' in window).toBe(hadMatchMedia);
    expect(window.innerWidth).not.toBe(320);
  });

  test('the renderer shows tabs on a wide screen and accordions on a narrow one', async () => {
    viewport(1280);
    const wide = render(<BehavioralTestWrapper questionnaire={tabbedQuestionnaire} />);
    await waitFor(() => {
      expect(wide.container.querySelector('[data-test="renderer-tab-list"]')).not.toBeNull();
    });
    expect(wide.container.querySelector('[data-test="renderer-accordion"]')).toBeNull();
    wide.unmount();

    viewport(600);
    const narrow = render(<BehavioralTestWrapper questionnaire={tabbedQuestionnaire} />);
    await waitFor(() => {
      expect(narrow.container.querySelector('[data-test="renderer-accordion"]')).not.toBeNull();
    });
    expect(narrow.container.querySelector('[data-test="renderer-tab-list"]')).toBeNull();
  });

  test('the renderer can show tabs from the smallest breakpoint', async () => {
    // useResponsive also evaluates down('xs'), whose query has a negative width.
    rendererConfigStore
      .getState()
      .setRendererConfig({ showTabbedFormAt: { query: 'up', start: 'xs' } });
    try {
      viewport(320);
      const { container } = render(<BehavioralTestWrapper questionnaire={tabbedQuestionnaire} />);
      await waitFor(() => {
        expect(container.querySelector('[data-test="renderer-tab-list"]')).not.toBeNull();
      });
    } finally {
      rendererConfigStore
        .getState()
        .setRendererConfig({ showTabbedFormAt: { query: 'up', start: 'md' } });
    }
  });
});
