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

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { Questionnaire, QuestionnaireResponse, ValueSet } from 'fhir/r4';
import {
  questionnaireResponseStore,
  questionnaireStore,
  rendererConfigStore,
  terminologyServerStore
} from '../stores';
import { formUpdateQueueStore } from '../stores/formUpdateQueueStore';
import { buildForm, destroyForm, waitForLatestBuild } from '../utils/manageForm';
import { processCalculatedExpressions } from '../utils/calculatedExpression';
import useBuildForm from '../hooks/useBuildForm';
import useInitialiseForm from '../hooks/useInitialiseForm';

// Regression tests for https://github.com/aehrc/smart-forms/issues/2260:
// the most recent buildForm() call wins, even when an earlier call finishes after it.

// Calls the real implementation; a test can hold the next call to keep a form update in progress
jest.mock('../utils/calculatedExpression', () => {
  const actual = jest.requireActual('../utils/calculatedExpression');
  return {
    ...actual,
    processCalculatedExpressions: jest.fn(actual.processCalculatedExpressions)
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function choiceQuestionnaire(id: string, valueSetUrl: string): Questionnaire {
  return {
    resourceType: 'Questionnaire',
    id,
    status: 'draft',
    item: [{ linkId: 'c', text: 'C', type: 'choice', answerValueSet: valueSetUrl }]
  };
}

const expansion: ValueSet = {
  resourceType: 'ValueSet',
  status: 'active',
  expansion: {
    timestamp: '2026-01-01',
    contains: [{ system: 'urn:t', code: 'a', display: 'A' }]
  }
};

const staleQ = choiceQuestionnaire('stale-q', 'https://example.test/vs-stale');
const freshQ: Questionnaire = {
  resourceType: 'Questionnaire',
  id: 'fresh-q',
  status: 'draft',
  item: [{ linkId: 'f', text: 'F', type: 'string' }]
};

function response(id: string): QuestionnaireResponse {
  return { resourceType: 'QuestionnaireResponse', id, status: 'in-progress' };
}

// Holds every $expand request whose query contains a key until the test releases it
let gates: Record<string, ReturnType<typeof deferred<ValueSet>>>;
let requestedKeys: string[];

beforeEach(() => {
  gates = { 'vs-stale': deferred<ValueSet>(), 'vs-fresh': deferred<ValueSet>() };
  requestedKeys = [];
  terminologyServerStore.getState().setRequestOptions({
    requestTimeoutMs: 30000,
    fetchTerminologyCallback: (query: string) => {
      const key = Object.keys(gates).find((k) => query.includes(k));
      if (!key) {
        return Promise.resolve(expansion);
      }
      requestedKeys.push(key);
      return gates[key].promise;
    }
  });
});

afterEach(() => {
  Object.values(gates).forEach((gate) => gate.resolve(expansion));
  terminologyServerStore.getState().resetRequestOptions();
  destroyForm();
});

// The renderer hooks that build a form, each rendered with a questionnaire
const hookCases: [string, (questionnaire: Questionnaire) => boolean][] = [
  ['useBuildForm', (questionnaire) => useBuildForm({ questionnaire }) as boolean],
  ['useInitialiseForm', (questionnaire) => useInitialiseForm(questionnaire)]
];

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

describe('buildForm called again before an earlier call finishes', () => {
  test('the stores keep the later form when the earlier build resolves last', async () => {
    const stalePromise = buildForm({
      questionnaire: staleQ,
      questionnaireResponse: response('stale-qr')
    });
    await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

    await buildForm({ questionnaire: freshQ, questionnaireResponse: response('fresh-qr') });
    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('fresh-q');
    expect(questionnaireResponseStore.getState().sourceResponse.id).toBe('fresh-qr');

    gates['vs-stale'].resolve(expansion);
    await stalePromise;
    await flush();

    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('fresh-q');
    expect(questionnaireStore.getState().itemMap).not.toHaveProperty('c');
    expect(questionnaireResponseStore.getState().sourceResponse.id).toBe('fresh-qr');
    expect(questionnaireResponseStore.getState().updatableResponse.id).toBe('fresh-qr');
  });

  test('a superseded call resolves without an error', async () => {
    const stalePromise = buildForm({ questionnaire: staleQ });
    await waitFor(() => expect(requestedKeys).toContain('vs-stale'));
    const freshPromise = buildForm({ questionnaire: freshQ });

    gates['vs-stale'].resolve(expansion);

    await expect(stalePromise).resolves.toBe(false);
    await expect(freshPromise).resolves.toBe(true);
  });

  test('a superseded call resolves to false even if its remaining work fails', async () => {
    const original = questionnaireStore.getState().buildSourceQuestionnaire;
    const gate = deferred<void>();

    try {
      questionnaireStore.setState({
        buildSourceQuestionnaire: async () => {
          await gate.promise;
          throw new Error('stale build failed');
        }
      });
      const stalePromise = buildForm({ questionnaire: staleQ });
      questionnaireStore.setState({ buildSourceQuestionnaire: original });

      await expect(buildForm({ questionnaire: freshQ })).resolves.toBe(true);

      gate.resolve();
      await expect(stalePromise).resolves.toBe(false);
      expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('fresh-q');
    } finally {
      questionnaireStore.setState({ buildSourceQuestionnaire: original });
    }
  });
});

describe('form updates for the previous form when buildForm is called', () => {
  const oldQ: Questionnaire = {
    resourceType: 'Questionnaire',
    id: 'old-q',
    status: 'draft',
    item: [{ linkId: 's', text: 'S', type: 'string' }]
  };
  const newQ: Questionnaire = {
    resourceType: 'Questionnaire',
    id: 'new-q',
    status: 'draft',
    item: [
      {
        linkId: 'n',
        text: 'N',
        type: 'integer',
        extension: [
          {
            url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
            valueExpression: { language: 'text/fhirpath', expression: '1 + 1' }
          }
        ]
      }
    ]
  };

  const mockedProcessCalculatedExpressions = jest.mocked(processCalculatedExpressions);

  // Holds the next processCalculatedExpressions() call until the returned gate is resolved
  function holdNextCalculation() {
    const gate = deferred<void>();
    const held = { started: false };
    const actual = jest.requireActual('../utils/calculatedExpression').processCalculatedExpressions;
    mockedProcessCalculatedExpressions.mockImplementationOnce(async (...args) => {
      held.started = true;
      await gate.promise;
      return actual(...args);
    });
    return { gate, held };
  }

  function enqueue(qr: QuestionnaireResponse) {
    formUpdateQueueStore.getState().enqueueFormUpdate({ questionnaireResponse: qr });
  }

  async function waitForQueueIdle() {
    await waitFor(() => expect(formUpdateQueueStore.getState().isProcessing).toBe(false));
    await flush();
  }

  afterEach(() => {
    formUpdateQueueStore.setState({ queue: [], isProcessing: false });
  });

  test('an update in progress does not overwrite the new form when it finishes', async () => {
    await buildForm({ questionnaire: oldQ, questionnaireResponse: response('old-qr') });
    const { gate, held } = holdNextCalculation();
    enqueue(response('old-qr-edit'));
    await waitFor(() => expect(held.started).toBe(true));

    await buildForm({ questionnaire: newQ, questionnaireResponse: response('new-qr') });
    expect(questionnaireStore.getState().calculatedExpressions).toHaveProperty('n');

    gate.resolve();
    await waitForQueueIdle();

    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('new-q');
    expect(questionnaireStore.getState().calculatedExpressions).toHaveProperty('n');
    expect(questionnaireResponseStore.getState().updatableResponse.id).toBe('new-qr');
  });

  test('queued updates are discarded and never write to the new form', async () => {
    await buildForm({ questionnaire: oldQ, questionnaireResponse: response('old-qr') });
    const { gate, held } = holdNextCalculation();
    enqueue(response('old-qr-edit-1'));
    await waitFor(() => expect(held.started).toBe(true));
    enqueue(response('old-qr-edit-2'));

    await buildForm({ questionnaire: newQ, questionnaireResponse: response('new-qr') });
    expect(formUpdateQueueStore.getState().queue).toEqual([]);

    gate.resolve();
    await waitForQueueIdle();

    expect(questionnaireResponseStore.getState().updatableResponse.id).toBe('new-qr');
  });

  test('updates made on the new form are not dropped when the stopped update finishes', async () => {
    await buildForm({ questionnaire: oldQ, questionnaireResponse: response('old-qr') });
    const stopped = holdNextCalculation();
    enqueue(response('old-qr-edit'));
    await waitFor(() => expect(stopped.held.started).toBe(true));

    await buildForm({ questionnaire: newQ, questionnaireResponse: response('new-qr') });

    // The new form's first update is in progress and its second is queued
    const current = holdNextCalculation();
    const firstEdit = response('new-qr-edit-1');
    const secondEdit = response('new-qr-edit-2');
    enqueue(firstEdit);
    await waitFor(() => expect(current.held.started).toBe(true));
    enqueue(secondEdit);

    // The stopped update finishes first: the new form's queue is untouched
    stopped.gate.resolve();
    await flush();
    expect(formUpdateQueueStore.getState().isProcessing).toBe(true);
    expect(
      formUpdateQueueStore.getState().queue.map((task) => task.questionnaireResponse.id)
    ).toEqual(['new-qr-edit-1', 'new-qr-edit-2']);

    current.gate.resolve();
    await waitForQueueIdle();

    expect(questionnaireResponseStore.getState().updatableResponse.id).toBe('new-qr-edit-2');
    expect(formUpdateQueueStore.getState().queue).toEqual([]);
    const processedIds = mockedProcessCalculatedExpressions.mock.calls.map(([, qr]) => qr.id);
    expect(processedIds.filter((id) => id === 'new-qr-edit-1')).toHaveLength(1);
    expect(processedIds.filter((id) => id === 'new-qr-edit-2')).toHaveLength(1);
  });
});

describe.each(hookCases)(
  '%s rerendered with a new questionnaire while the first build is waiting',
  (_, useHook) => {
    test('isBuilding is not cleared by the superseded build, and the new form is built', async () => {
      const freshChoiceQ = choiceQuestionnaire('fresh-q', 'https://example.test/vs-fresh');

      const { result, rerender } = renderHook(({ questionnaire }) => useHook(questionnaire), {
        initialProps: { questionnaire: staleQ }
      });
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      rerender({ questionnaire: freshChoiceQ });
      await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));

      // The superseded build finishes first: the form is still building
      gates['vs-stale'].resolve(expansion);
      await flush();
      expect(result.current).toBe(true);

      gates['vs-fresh'].resolve(expansion);
      await waitFor(() => expect(result.current).toBe(false));
      expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('fresh-q');
    });

    test('isBuilding is cleared when the build fails', async () => {
      const error = new Error('build failed');
      const original = questionnaireStore.getState().buildSourceQuestionnaire;
      questionnaireStore.setState({ buildSourceQuestionnaire: () => Promise.reject(error) });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        const { result } = renderHook(() => useHook(freshQ));
        await waitFor(() => expect(result.current).toBe(false));
        expect(consoleError).toHaveBeenCalledWith('buildForm(): Failed to build form', error);
      } finally {
        questionnaireStore.setState({ buildSourceQuestionnaire: original });
        consoleError.mockRestore();
      }
    });
  }
);

describe('buildForm called while the previous form is still in use or unfinished', () => {
  const calculatedN = {
    linkId: 'n',
    text: 'N',
    type: 'integer' as const,
    extension: [
      {
        url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
        valueExpression: { language: 'text/fhirpath', expression: '1 + 1' }
      }
    ]
  };

  const mockedProcessCalculatedExpressions = jest.mocked(processCalculatedExpressions);

  function holdNextCalculation() {
    const gate = deferred<void>();
    const held = { started: false };
    const actual = jest.requireActual('../utils/calculatedExpression').processCalculatedExpressions;
    mockedProcessCalculatedExpressions.mockImplementationOnce(async (...args) => {
      held.started = true;
      await gate.promise;
      return actual(...args);
    });
    return { gate, held };
  }

  afterEach(() => {
    formUpdateQueueStore.setState({ queue: [], isProcessing: false });
  });

  test('an edit on the old form, made while the new form is building, does not overwrite the new form', async () => {
    const oldQ: Questionnaire = {
      resourceType: 'Questionnaire',
      id: 'old-q',
      status: 'draft',
      item: [{ linkId: 's', text: 'S', type: 'string' }]
    };
    // Waits on the vs-fresh $expand, so the old form stays rendered and editable meanwhile
    const newQ: Questionnaire = {
      resourceType: 'Questionnaire',
      id: 'new-q',
      status: 'draft',
      item: [
        calculatedN,
        { linkId: 'c', text: 'C', type: 'choice', answerValueSet: 'https://example.test/vs-fresh' }
      ]
    };

    await buildForm({ questionnaire: oldQ, questionnaireResponse: response('old-qr') });
    const newPromise = buildForm({
      questionnaire: newQ,
      questionnaireResponse: response('new-qr')
    });
    await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));

    // The user types into the old form; the update is enqueued after resetQueue() ran
    const oldEdit = holdNextCalculation();
    formUpdateQueueStore
      .getState()
      .enqueueFormUpdate({ questionnaireResponse: response('old-qr-edit') });
    await waitFor(() => expect(oldEdit.held.started).toBe(true));

    gates['vs-fresh'].resolve(expansion);
    await expect(newPromise).resolves.toBe(true);

    oldEdit.gate.resolve();
    await waitFor(() => expect(formUpdateQueueStore.getState().isProcessing).toBe(false));
    await flush();

    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('new-q');
    expect(questionnaireStore.getState().calculatedExpressions).toHaveProperty('n');
    expect(questionnaireResponseStore.getState().updatableResponse.id).toBe('new-qr');
  });

  test('when the newer build fails, the replaced build does not leave a half-built form', async () => {
    const formA: Questionnaire = {
      resourceType: 'Questionnaire',
      id: 'a-q',
      status: 'draft',
      item: [calculatedN]
    };

    // Build A stops in its initial updateExpressions, before the calculated answer is written
    const aCalculation = holdNextCalculation();
    const aPromise = buildForm({ questionnaire: formA, questionnaireResponse: response('a-qr') });
    await waitFor(() => expect(aCalculation.held.started).toBe(true));

    // Build B replaces A, then fails (for example, the terminology server is down)
    const original = questionnaireStore.getState().buildSourceQuestionnaire;
    const error = new Error('terminology server down');
    try {
      questionnaireStore.setState({ buildSourceQuestionnaire: () => Promise.reject(error) });
      await expect(buildForm({ questionnaire: freshQ })).rejects.toBe(error);
    } finally {
      questionnaireStore.setState({ buildSourceQuestionnaire: original });
    }

    aCalculation.gate.resolve();
    await expect(aPromise).resolves.toBe(false);
    await flush();

    // Either A was finished, or no part of A is left in the stores
    const nAnswer = questionnaireResponseStore
      .getState()
      .updatableResponse.item?.find((item) => item.linkId === 'n')?.answer?.[0]?.valueInteger;
    const formState =
      questionnaireStore.getState().sourceQuestionnaire.id !== 'a-q'
        ? 'no form A'
        : nAnswer === 2
          ? 'complete form A'
          : 'half-built form A';
    expect(['no form A', 'complete form A']).toContain(formState);
  });

  test.each(hookCases)(
    '%s keeps isBuilding true while a buildForm() call made elsewhere is still building',
    async (_, useHook) => {
      const { result } = renderHook(() => useHook(staleQ));
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      // Another caller (for example, prepopulation) builds a form directly
      const externalPromise = buildForm({
        questionnaire: choiceQuestionnaire('fresh-q', 'https://example.test/vs-fresh')
      });
      await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));

      // The hook's own build is replaced and resolves false; the newer build is still waiting
      gates['vs-stale'].resolve(expansion);
      await flush();
      expect(result.current).toBe(true);

      // Once the newer build finishes, the hook stops reporting a build
      gates['vs-fresh'].resolve(expansion);
      await expect(externalPromise).resolves.toBe(true);
      await waitFor(() => expect(result.current).toBe(false));
    }
  );
});

describe('buildForm called by a store subscriber, or failing after it replaced another call', () => {
  const mockedProcessCalculatedExpressions = jest.mocked(processCalculatedExpressions);
  const originalBuildSourceQuestionnaire = questionnaireStore.getState().buildSourceQuestionnaire;
  const error = new Error('build failed');

  function stringQuestionnaire(id: string): Questionnaire {
    return {
      resourceType: 'Questionnaire',
      id,
      status: 'draft',
      item: [{ linkId: 's', text: 'S', type: 'string' }]
    };
  }

  function holdNextCalculation() {
    const gate = deferred<void>();
    const held = { started: false };
    const actual = jest.requireActual('../utils/calculatedExpression').processCalculatedExpressions;
    mockedProcessCalculatedExpressions.mockImplementationOnce(async (...args) => {
      held.started = true;
      await gate.promise;
      return actual(...args);
    });
    return { gate, held };
  }

  function expectNoForm() {
    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBeUndefined();
    expect(questionnaireResponseStore.getState().sourceResponse.id).toBeUndefined();
    expect(questionnaireResponseStore.getState().updatableResponse.id).toBeUndefined();
  }

  afterEach(() => {
    questionnaireStore.setState({ buildSourceQuestionnaire: originalBuildSourceQuestionnaire });
    formUpdateQueueStore.setState({ queue: [], isProcessing: false });
  });

  test('a call that fails before publishing its form keeps the last built form', async () => {
    await buildForm({
      questionnaire: stringQuestionnaire('built-q'),
      questionnaireResponse: response('built-qr')
    });

    questionnaireStore.setState({ buildSourceQuestionnaire: () => Promise.reject(error) });
    await expect(buildForm({ questionnaire: stringQuestionnaire('b-q') })).rejects.toBe(error);

    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('built-q');
    expect(questionnaireResponseStore.getState().sourceResponse.id).toBe('built-qr');
  });

  test('a newer call that fails leaves no half-built form, even when started while the earlier call publishes its questionnaire', async () => {
    await buildForm({
      questionnaire: stringQuestionnaire('built-q'),
      questionnaireResponse: response('built-qr')
    });

    let newerPromise!: Promise<boolean>;
    const unsubscribe = questionnaireStore.subscribe((state) => {
      if (state.sourceQuestionnaire.id !== 'a-q') {
        return;
      }
      unsubscribe();
      questionnaireStore.setState({ buildSourceQuestionnaire: () => Promise.reject(error) });
      newerPromise = buildForm({ questionnaire: stringQuestionnaire('b-q') });
    });

    try {
      await expect(
        buildForm({
          questionnaire: stringQuestionnaire('a-q'),
          questionnaireResponse: response('a-qr')
        })
      ).resolves.toBe(false);
      await expect(newerPromise).rejects.toBe(error);
    } finally {
      unsubscribe();
    }

    expectNoForm();
  });

  test('a newer call that fails in its own first expression run leaves no half-built form', async () => {
    const aCalculation = holdNextCalculation();
    const aPromise = buildForm({
      questionnaire: stringQuestionnaire('a-q'),
      questionnaireResponse: response('a-qr')
    });
    await waitFor(() => expect(aCalculation.held.started).toBe(true));

    mockedProcessCalculatedExpressions.mockRejectedValueOnce(error);
    await expect(
      buildForm({
        questionnaire: stringQuestionnaire('b-q'),
        questionnaireResponse: response('b-qr')
      })
    ).rejects.toBe(error);
    expectNoForm();

    aCalculation.gate.resolve();
    await expect(aPromise).resolves.toBe(false);
    expectNoForm();
  });

  test('an edit on the replaced form does not restore it after the newer call fails', async () => {
    const aCalculation = holdNextCalculation();
    const aPromise = buildForm({
      questionnaire: stringQuestionnaire('a-q'),
      questionnaireResponse: response('a-qr')
    });
    await waitFor(() => expect(aCalculation.held.started).toBe(true));

    const bGate = deferred<void>();
    questionnaireStore.setState({
      buildSourceQuestionnaire: async () => {
        await bGate.promise;
        throw error;
      }
    });
    const bPromise = buildForm({ questionnaire: stringQuestionnaire('b-q') });

    // The user edits form A while B is building
    const edit = holdNextCalculation();
    formUpdateQueueStore
      .getState()
      .enqueueFormUpdate({ questionnaireResponse: response('a-edit') });
    await waitFor(() => expect(edit.held.started).toBe(true));

    bGate.resolve();
    await expect(bPromise).rejects.toBe(error);
    expectNoForm();

    aCalculation.gate.resolve();
    await expect(aPromise).resolves.toBe(false);
    edit.gate.resolve();
    await waitFor(() => expect(formUpdateQueueStore.getState().isProcessing).toBe(false));
    await flush();

    expectNoForm();
  });

  test('a newer call started by a config subscriber keeps its terminology URL and is the one waited for', async () => {
    const configBefore = rendererConfigStore.getState();
    const bGate = deferred<void>();
    questionnaireStore.setState({
      buildSourceQuestionnaire: async (...args) => {
        if (args[0].id === 'b-q') {
          await bGate.promise;
        }
        return originalBuildSourceQuestionnaire(...args);
      }
    });

    let newerPromise!: Promise<boolean>;
    const unsubscribe = rendererConfigStore.subscribe(() => {
      unsubscribe();
      newerPromise = buildForm({
        questionnaire: stringQuestionnaire('b-q'),
        terminologyServerUrl: 'https://b.example.test'
      });
    });

    try {
      await expect(
        buildForm({
          questionnaire: stringQuestionnaire('a-q'),
          rendererConfigOptions: { hideQuestionnaireTitle: true },
          terminologyServerUrl: 'https://a.example.test'
        })
      ).resolves.toBe(false);
      expect(terminologyServerStore.getState().url).toBe('https://b.example.test');

      let isSettled = false;
      const waiting = waitForLatestBuild().then(() => {
        isSettled = true;
      });
      await flush();
      expect(isSettled).toBe(false);

      bGate.resolve();
      await expect(newerPromise).resolves.toBe(true);
      await waiting;
      expect(terminologyServerStore.getState().url).toBe('https://b.example.test');
    } finally {
      unsubscribe();
      rendererConfigStore.setState(configBefore, true);
    }
  });

  test('a call replaced while it resets the page resolves to false', async () => {
    let newerPromise!: Promise<boolean>;
    const unsubscribe = questionnaireStore.subscribe((state, previous) => {
      if (state.sourceQuestionnaire.id !== 'a-q') {
        return;
      }
      // The user moves to the next page as soon as form A appears
      if (previous.sourceQuestionnaire.id !== 'a-q') {
        state.switchPage(1);
      }
      // Something navigates away from form A when its build resets the page
      if (previous.currentPageIndex === 1 && state.currentPageIndex === 0) {
        unsubscribe();
        newerPromise = buildForm({ questionnaire: stringQuestionnaire('b-q') });
      }
    });

    try {
      await expect(buildForm({ questionnaire: stringQuestionnaire('a-q') })).resolves.toBe(false);
      await expect(newerPromise).resolves.toBe(true);
    } finally {
      unsubscribe();
    }
  });

  test.each(hookCases)(
    '%s stops building when a third call wins while the second is still waiting',
    async (_, useHook) => {
      const { result } = renderHook(() => useHook(staleQ));
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      const secondPromise = buildForm({
        questionnaire: choiceQuestionnaire('second-q', 'https://example.test/vs-fresh')
      });
      await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));
      gates['vs-stale'].resolve(expansion);
      await flush();
      expect(result.current).toBe(true);

      // A third call replaces the second and finishes while the second is still waiting
      await act(async () => {
        await expect(buildForm({ questionnaire: freshQ })).resolves.toBe(true);
      });
      await waitFor(() => expect(result.current).toBe(false));

      gates['vs-fresh'].resolve(expansion);
      await expect(secondPromise).resolves.toBe(false);
    }
  );
});

describe('buildForm failing in a synchronous step, or replaced during its cleanup', () => {
  const mockedProcessCalculatedExpressions = jest.mocked(processCalculatedExpressions);
  const originalBuildSourceQuestionnaire = questionnaireStore.getState().buildSourceQuestionnaire;
  const configBefore = rendererConfigStore.getState();
  const error = new Error('build failed');

  function stringQuestionnaire(id: string, regex?: string): Questionnaire {
    return {
      resourceType: 'Questionnaire',
      id,
      status: 'draft',
      item: [
        {
          linkId: 's',
          text: 'S',
          type: 'string',
          ...(regex && {
            extension: [
              { url: 'http://hl7.org/fhir/StructureDefinition/regex', valueString: regex }
            ]
          })
        }
      ]
    };
  }

  // Validating this answer throws a SyntaxError while the response is built
  const invalidRegexForm = {
    questionnaire: stringQuestionnaire('b-q', '['),
    questionnaireResponse: {
      ...response('b-qr'),
      item: [{ linkId: 's', answer: [{ valueString: 'abc' }] }]
    }
  };

  function formIds() {
    return [
      questionnaireStore.getState().sourceQuestionnaire.id,
      questionnaireResponseStore.getState().sourceResponse.id,
      questionnaireResponseStore.getState().updatableResponse.id
    ];
  }

  beforeEach(async () => {
    await buildForm({
      questionnaire: stringQuestionnaire('built-q'),
      questionnaireResponse: response('built-qr')
    });
  });

  afterEach(() => {
    questionnaireStore.setState({ buildSourceQuestionnaire: originalBuildSourceQuestionnaire });
    rendererConfigStore.setState(configBefore, true);
  });

  test('a call that fails in a store subscriber does not make a later failed call destroy the last built form', async () => {
    const unsubscribe = rendererConfigStore.subscribe(() => {
      unsubscribe();
      throw error;
    });
    try {
      await expect(
        buildForm({
          questionnaire: stringQuestionnaire('a-q'),
          rendererConfigOptions: { hideQuestionnaireTitle: true }
        })
      ).rejects.toBe(error);
    } finally {
      unsubscribe();
    }
    expect(formIds()).toEqual(['built-q', 'built-qr', 'built-qr']);

    questionnaireStore.setState({ buildSourceQuestionnaire: () => Promise.reject(error) });
    await expect(buildForm({ questionnaire: stringQuestionnaire('b-q') })).rejects.toBe(error);
    expect(formIds()).toEqual(['built-q', 'built-qr', 'built-qr']);
  });

  test('a call whose response fails validation after its questionnaire is published leaves no half-built form', async () => {
    await expect(buildForm(invalidRegexForm)).rejects.toThrow(SyntaxError);
    expect(formIds()).toEqual([undefined, undefined, undefined]);
  });

  test('a call whose questionnaire subscriber throws leaves no half-built form', async () => {
    const unsubscribe = questionnaireStore.subscribe((state) => {
      if (state.sourceQuestionnaire.id === 'b-q') {
        unsubscribe();
        throw error;
      }
    });
    try {
      await expect(
        buildForm({
          questionnaire: stringQuestionnaire('b-q'),
          questionnaireResponse: response('b-qr')
        })
      ).rejects.toBe(error);
    } finally {
      unsubscribe();
    }
    expect(formIds()).toEqual([undefined, undefined, undefined]);
  });

  test('a call that fails in its first expression run, replacing no other call, keeps its form', async () => {
    mockedProcessCalculatedExpressions.mockRejectedValueOnce(error);
    await expect(
      buildForm({
        questionnaire: stringQuestionnaire('b-q'),
        questionnaireResponse: response('b-qr')
      })
    ).rejects.toBe(error);
    expect(formIds()).toEqual(['b-q', 'b-qr', 'b-qr']);
  });

  test('a failed call resolves to false if destroying its form starts a newer call', async () => {
    let newerPromise!: Promise<boolean>;
    const unsubscribe = questionnaireStore.subscribe((state, previous) => {
      if (previous.sourceQuestionnaire.id === 'b-q' && !state.sourceQuestionnaire.id) {
        unsubscribe();
        newerPromise = buildForm({
          questionnaire: stringQuestionnaire('c-q'),
          questionnaireResponse: response('c-qr')
        });
      }
    });
    try {
      await expect(buildForm(invalidRegexForm)).resolves.toBe(false);
      await expect(newerPromise).resolves.toBe(true);
    } finally {
      unsubscribe();
    }
    expect(formIds()).toEqual(['c-q', 'c-qr', 'c-qr']);
  });

  test.each(hookCases)(
    '%s stops building once a call made elsewhere finishes, while its own build is still waiting',
    async (_, useHook) => {
      const { result } = renderHook(() => useHook(staleQ));
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      await act(async () => {
        await expect(buildForm({ questionnaire: freshQ })).resolves.toBe(true);
      });
      await waitFor(() => expect(result.current).toBe(false));
    }
  );
});
