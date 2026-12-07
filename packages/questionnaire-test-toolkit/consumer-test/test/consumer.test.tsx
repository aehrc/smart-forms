/**
 * Runs in a project outside the workspace, against the toolkit installed from a tarball or from
 * npm. Importing the package is too weak a check, so it also mounts a form, records an
 * interaction and extracts through the wrapper.
 */
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  BehavioralTestWrapper,
  getInputText,
  inputText,
  invokeExtract,
  terminologyServerUrl
} from '@aehrc/questionnaire-test-toolkit';
import type {
  BehavioralTestWrapperProps,
  ExtractResultSpy
} from '@aehrc/questionnaire-test-toolkit';
import { QMinimalExtract } from './QMinimalExtract';

describe('installed toolkit', () => {
  it('exports the constants and types it promises', () => {
    expect(terminologyServerUrl).toBe('https://r4.ontoserver.csiro.au/fhir');

    // Compile-time checks: these types must be usable by an external consumer.
    const props: BehavioralTestWrapperProps = { questionnaire: QMinimalExtract };
    const spy: ExtractResultSpy = vi.fn();
    expect(props.questionnaire.id).toBe('MinimalExtract');
    expect(spy.mock.lastCall).toBeUndefined();
  });

  it('mounts a questionnaire and records an interaction', async () => {
    const { container } = render(<BehavioralTestWrapper questionnaire={QMinimalExtract} />);

    await inputText(container, 'weight', '72');

    expect(await getInputText(container, 'weight')).toBe('72');
  });

  it('extracts through the wrapper save button', async () => {
    const onExtractResult = vi.fn();
    const { container } = render(
      <BehavioralTestWrapper questionnaire={QMinimalExtract} onExtractResult={onExtractResult} />
    );

    await inputText(container, 'weight', '72');
    const bundle = await invokeExtract(container, onExtractResult);

    expect(bundle.resourceType).toBe('Bundle');
    const observation = bundle.entry?.[0]?.resource as { valueString?: string } | undefined;
    expect(observation?.valueString).toBe('72');
  });
});
