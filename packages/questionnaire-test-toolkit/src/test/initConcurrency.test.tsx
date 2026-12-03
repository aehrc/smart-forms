import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { buildForm } from '@aehrc/smart-forms-renderer';
import { populateQuestionnaire } from '@aehrc/sdc-populate';
import { BehavioralTestWrapper, getInputText } from '@aehrc/questionnaire-test-toolkit';
import type { Patient, Questionnaire, QuestionnaireResponse } from 'fhir/r4';

vi.mock('@aehrc/smart-forms-renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aehrc/smart-forms-renderer')>();
  return { ...actual, buildForm: vi.fn(actual.buildForm) };
});

vi.mock('@aehrc/sdc-populate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aehrc/sdc-populate')>();
  return { ...actual, populateQuestionnaire: vi.fn(actual.populateQuestionnaire) };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'draft',
  item: [{ linkId: 'name', text: 'Name', type: 'string' }]
};
const patient: Patient = { resourceType: 'Patient', id: 'patient-1' };
const nextPatient: Patient = { resourceType: 'Patient', id: 'patient-2' };
const response = (name: string): QuestionnaireResponse => ({
  resourceType: 'QuestionnaireResponse',
  status: 'in-progress',
  item: [{ linkId: 'name', answer: [{ valueString: name }] }]
});
const oldResponse = response('Old');
const newResponse = response('New');
const populated = (qr: QuestionnaireResponse) => ({
  populateSuccess: true,
  populateResult: { populatedResponse: qr }
});

beforeEach(() => {
  vi.mocked(buildForm).mockClear();
  vi.mocked(populateQuestionnaire).mockClear();
});

describe('initialisation concurrency', () => {
  test.each(['success', 'failure'] as const)(
    'ignores an old population %s after the new form is ready',
    async (outcome) => {
      const oldPopulation = deferred<Awaited<ReturnType<typeof populateQuestionnaire>>>();
      vi.mocked(populateQuestionnaire)
        .mockReturnValueOnce(oldPopulation.promise)
        .mockResolvedValueOnce(populated(newResponse));
      const { container, rerender } = render(
        <BehavioralTestWrapper questionnaire={questionnaire} patient={patient} />
      );
      rerender(<BehavioralTestWrapper questionnaire={questionnaire} patient={nextPatient} />);
      await waitFor(async () => expect(await getInputText(container, 'Name')).toBe('New'));

      await act(async () => {
        if (outcome === 'success') oldPopulation.resolve(populated(oldResponse));
        else oldPopulation.reject(new Error('Old failure'));
        await oldPopulation.promise.catch(() => {});
      });

      expect(container.querySelector('[data-testid="toolkit-init-error"]')).toBeNull();
      expect(await getInputText(container, 'Name')).toBe('New');
      expect(buildForm).toHaveBeenCalledTimes(1);
    }
  );

  test('keeps callback failures and loading state local to each population', async () => {
    const oldRequest = deferred<unknown>();
    const newRequest = deferred<unknown>();
    // Model population tolerating a callback rejection and returning a warning/success.
    vi.mocked(populateQuestionnaire)
      .mockImplementationOnce(async (params) => {
        await params
          .fetchResourceCallback('Patient/1', params.fetchResourceRequestConfig)
          .catch(() => {});
        return populated(oldResponse);
      })
      .mockImplementationOnce(async (params) => {
        await params.fetchResourceCallback('Patient/2', params.fetchResourceRequestConfig);
        return populated(newResponse);
      });
    const { container, rerender } = render(
      <BehavioralTestWrapper
        questionnaire={questionnaire}
        patient={patient}
        fetchResourceCallback={() => oldRequest.promise}
      />
    );
    rerender(
      <BehavioralTestWrapper
        questionnaire={questionnaire}
        patient={nextPatient}
        fetchResourceCallback={() => newRequest.promise}
      />
    );
    await act(async () => {
      oldRequest.reject(new Error('Old request failed'));
    });
    const textWhileLoading = container.textContent;
    await act(async () => {
      newRequest.resolve({});
    });
    expect(textWhileLoading).toBe('Loading...');
    await waitFor(async () => expect(await getInputText(container, 'Name')).toBe('New'));
    expect(container.querySelector('[data-testid="toolkit-init-error"]')).toBeNull();
  });

  test('does not build after unmounting during population', async () => {
    const population = deferred<Awaited<ReturnType<typeof populateQuestionnaire>>>();
    vi.mocked(populateQuestionnaire).mockReturnValueOnce(population.promise);
    const { unmount } = render(
      <BehavioralTestWrapper questionnaire={questionnaire} patient={patient} />
    );
    unmount();
    await act(async () => {
      population.resolve(populated(oldResponse));
    });
    expect(buildForm).not.toHaveBeenCalled();
  });
});
