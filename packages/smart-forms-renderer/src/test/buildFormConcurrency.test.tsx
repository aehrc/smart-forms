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
import { emptyQuestionnaire, emptyResponse } from '../utils/emptyResource';
import * as manageForm from '../utils/manageForm';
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
          extension: [{ url: 'http://hl7.org/fhir/StructureDefinition/regex', valueString: regex }]
        })
      }
    ]
  };
}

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

const originalBuildSourceQuestionnaire = questionnaireStore.getState().buildSourceQuestionnaire;

function formIds() {
  return [
    questionnaireStore.getState().sourceQuestionnaire.id,
    questionnaireResponseStore.getState().sourceResponse.id,
    questionnaireResponseStore.getState().updatableResponse.id
  ];
}

// resetQueue() marks the queue idle immediately. Wait for the original async task itself.
function startEdit(qr: QuestionnaireResponse): Promise<void> {
  const original = formUpdateQueueStore.getState()._startProcessing;
  const start = jest.fn(original);
  formUpdateQueueStore.setState({ _startProcessing: start });
  try {
    enqueue(qr);
    const task = start.mock.results[0].value;
    expect(task).toBeInstanceOf(Promise);
    return task;
  } finally {
    formUpdateQueueStore.setState({ _startProcessing: original });
  }
}

function expectNoForm() {
  expect(questionnaireStore.getState().sourceQuestionnaire).toEqual(emptyQuestionnaire);
  expect(questionnaireResponseStore.getState().sourceResponse).toEqual(emptyResponse);
  expect(questionnaireResponseStore.getState().updatableResponse).toEqual(emptyResponse);
}

// Holds every $expand request whose query contains a key until the test releases it
let gates: Record<string, ReturnType<typeof deferred<ValueSet>>>;
let requestedKeys: string[];

beforeEach(() => {
  mockedProcessCalculatedExpressions.mockClear();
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
  jest.restoreAllMocks();
  questionnaireStore.setState({ buildSourceQuestionnaire: originalBuildSourceQuestionnaire });
  formUpdateQueueStore.getState().resetQueue();
  Object.values(gates).forEach((gate) => gate.resolve(expansion));
  terminologyServerStore.getState().resetRequestOptions();
  destroyForm();
});

// The renderer hooks that build a form, each rendered with a questionnaire
const hookCases: [string, (questionnaire: Questionnaire) => boolean][] = [
  ['useBuildForm', (questionnaire) => useBuildForm({ questionnaire }) as boolean],
  ['useInitialiseForm', (questionnaire) => useInitialiseForm(questionnaire)]
];

// Observe the real build started by the hook, including when an external call replaces it.
function observeNextBuild() {
  const builds = jest.spyOn(manageForm, 'buildForm');
  return async () => {
    await act(async () => {
      gates['vs-stale'].resolve(expansion);
      await expect(builds.mock.results[0].value).resolves.toBe(false);
    });
  };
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
  const oldQ = stringQuestionnaire('old-q');
  const newQ: Questionnaire = {
    resourceType: 'Questionnaire',
    id: 'new-q',
    status: 'draft',
    item: [calculatedN]
  };

  test('a new build drops queued edits immediately and blocks writes from the running edit', async () => {
    await buildForm({ questionnaire: oldQ, questionnaireResponse: response('old-qr') });
    const { gate, held } = holdNextCalculation();
    const running = startEdit(response('old-qr-edit-1'));
    await waitFor(() => expect(held.started).toBe(true));
    enqueue(response('old-qr-edit-2'));
    expect(formUpdateQueueStore.getState().queue).toHaveLength(2);

    // A variable puts the new response's id into the FHIRPath context
    const newQWithContext: Questionnaire = {
      ...newQ,
      extension: [
        {
          url: 'http://hl7.org/fhir/StructureDefinition/variable',
          valueExpression: {
            name: 'responseId',
            language: 'text/fhirpath',
            expression: '%resource.id'
          }
        }
      ]
    };
    const building = buildForm({
      questionnaire: newQWithContext,
      questionnaireResponse: response('new-qr')
    });
    expect(formUpdateQueueStore.getState().queue).toEqual([]);
    await expect(building).resolves.toBe(true);
    expect(questionnaireStore.getState().fhirPathContext).toHaveProperty('responseId', ['new-qr']);
    const context = structuredClone(questionnaireStore.getState().fhirPathContext);

    gate.resolve();
    await running;
    expect(formIds()).toEqual(['new-q', 'new-qr', 'new-qr']);
    expect(questionnaireStore.getState().calculatedExpressions).toHaveProperty('n');
    expect(questionnaireStore.getState().fhirPathContext).toEqual(context);
    expect(mockedProcessCalculatedExpressions.mock.calls.map(([, qr]) => qr.id)).not.toContain(
      'old-qr-edit-2'
    );
  });

  test('updates made on the new form are not dropped when the stopped update finishes', async () => {
    await buildForm({ questionnaire: oldQ, questionnaireResponse: response('old-qr') });
    const stopped = holdNextCalculation();
    const stoppedTask = startEdit(response('old-qr-edit'));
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
    await stoppedTask;
    expect(formUpdateQueueStore.getState().isProcessing).toBe(true);
    expect(
      formUpdateQueueStore.getState().queue.map((task) => task.questionnaireResponse.id)
    ).toEqual(['new-qr-edit-1', 'new-qr-edit-2']);

    current.gate.resolve();
    await waitFor(() => expect(formUpdateQueueStore.getState().isProcessing).toBe(false));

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

      const finishStaleBuild = observeNextBuild();
      const { result, rerender } = renderHook(({ questionnaire }) => useHook(questionnaire), {
        initialProps: { questionnaire: staleQ }
      });
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      rerender({ questionnaire: freshChoiceQ });
      await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));

      // The superseded build finishes first: the form is still building
      await finishStaleBuild();
      expect(result.current).toBe(true);

      await act(async () => {
        gates['vs-fresh'].resolve(expansion);
        await waitForLatestBuild();
      });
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
        expect(consoleError).toHaveBeenCalledWith(expect.any(String), error);
      } finally {
        questionnaireStore.setState({ buildSourceQuestionnaire: original });
        consoleError.mockRestore();
      }
    });
  }
);

describe('buildForm called while the previous form is still in use or unfinished', () => {
  test('an edit on the old form, made while the new form is building, does not overwrite the new form', async () => {
    const oldQ = stringQuestionnaire('old-q');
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
    const running = startEdit(response('old-qr-edit'));
    await waitFor(() => expect(oldEdit.held.started).toBe(true));

    gates['vs-fresh'].resolve(expansion);
    await expect(newPromise).resolves.toBe(true);

    oldEdit.gate.resolve();
    await running;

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
    expectNoForm();

    aCalculation.gate.resolve();
    await expect(aPromise).resolves.toBe(false);
    expectNoForm();
  });

  test.each(hookCases)(
    '%s keeps isBuilding true while a buildForm() call made elsewhere is still building',
    async (_, useHook) => {
      const finishStaleBuild = observeNextBuild();
      const { result } = renderHook(() => useHook(staleQ));
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      // Another caller (for example, prepopulation) builds a form directly
      const externalPromise = buildForm({
        questionnaire: choiceQuestionnaire('fresh-q', 'https://example.test/vs-fresh')
      });
      await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));

      // The hook's own build is replaced and resolves false; the newer build is still waiting
      await finishStaleBuild();
      expect(result.current).toBe(true);

      // Once the newer build finishes, the hook stops reporting a build
      await act(async () => {
        gates['vs-fresh'].resolve(expansion);
        await expect(externalPromise).resolves.toBe(true);
      });
      await waitFor(() => expect(result.current).toBe(false));
    }
  );
});

describe('buildForm called by a store subscriber, or failing after it replaced another call', () => {
  const error = new Error('build failed');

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
    const running = startEdit(response('a-edit'));
    await waitFor(() => expect(edit.held.started).toBe(true));

    bGate.resolve();
    await expect(bPromise).rejects.toBe(error);
    expectNoForm();

    aCalculation.gate.resolve();
    await expect(aPromise).resolves.toBe(false);
    edit.gate.resolve();
    await running;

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
      // Let already settled promises run while B is held.
      await new Promise((resolve) => setTimeout(resolve, 0));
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

  test.each(['page', 'tab'] as const)(
    'a call replaced while it resets the %s resolves to false',
    async (kind) => {
      const index = kind === 'page' ? 'currentPageIndex' : 'currentTabIndex';
      let newerPromise!: Promise<boolean>;
      const unsubscribe = questionnaireStore.subscribe((state, previous) => {
        if (state.sourceQuestionnaire.id !== 'a-q') {
          return;
        }
        // The user navigates as soon as form A appears
        if (previous.sourceQuestionnaire.id !== 'a-q') {
          if (kind === 'page') state.switchPage(1);
          else state.switchTab(1);
        }
        // Something navigates away from form A when its build resets navigation
        if (previous[index] === 1 && state[index] === 0) {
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
    }
  );

  test.each(hookCases)(
    '%s stops building when a third call wins while the second is still waiting',
    async (_, useHook) => {
      const finishStaleBuild = observeNextBuild();
      const { result } = renderHook(() => useHook(staleQ));
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      const secondPromise = buildForm({
        questionnaire: choiceQuestionnaire('second-q', 'https://example.test/vs-fresh')
      });
      await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));
      await finishStaleBuild();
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
  const configBefore = rendererConfigStore.getState();
  const error = new Error('build failed');

  // Validating this answer throws a SyntaxError while the response is built
  const invalidRegexForm = {
    questionnaire: stringQuestionnaire('b-q', '['),
    questionnaireResponse: {
      ...response('b-qr'),
      item: [{ linkId: 's', answer: [{ valueString: 'abc' }] }]
    }
  };

  beforeEach(async () => {
    await buildForm({
      questionnaire: stringQuestionnaire('built-q'),
      questionnaireResponse: response('built-qr')
    });
  });

  afterEach(() => {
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
    expectNoForm();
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
    expectNoForm();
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
      const finishStaleBuild = observeNextBuild();
      const { result } = renderHook(() => useHook(staleQ));
      await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

      await act(async () => {
        await expect(buildForm({ questionnaire: freshQ })).resolves.toBe(true);
      });
      await waitFor(() => expect(result.current).toBe(false));
      await finishStaleBuild();
      expect(result.current).toBe(false);
    }
  );
});

describe('buildForm failing before any overlapping call published its questionnaire', () => {
  const configBefore = rendererConfigStore.getState();
  const error = new Error('config subscriber failed');

  // Build form X, then edit it without saving
  async function buildEditedForm() {
    await buildForm({ questionnaire: freshQ, questionnaireResponse: response('x-qr') });
    const edit: QuestionnaireResponse = {
      ...response('x-qr'),
      item: [{ linkId: 'f', answer: [{ valueString: 'unsaved text' }] }]
    };
    questionnaireResponseStore.getState().updateResponse(edit, false);
    const { sourceResponse, updatableResponse, formChangesHistory } =
      questionnaireResponseStore.getState();
    expect(updatableResponse).toEqual(edit);
    expect(formChangesHistory).toHaveLength(1);
    return {
      sourceQuestionnaire: questionnaireStore.getState().sourceQuestionnaire,
      sourceResponse,
      updatableResponse,
      formChangesHistory
    };
  }

  function expectForm(form: Awaited<ReturnType<typeof buildEditedForm>>) {
    expect(questionnaireStore.getState().sourceQuestionnaire).toEqual(form.sourceQuestionnaire);
    const { sourceResponse, updatableResponse, formChangesHistory } =
      questionnaireResponseStore.getState();
    expect(sourceResponse).toEqual(form.sourceResponse);
    expect(updatableResponse).toEqual(form.updatableResponse);
    expect(formChangesHistory).toEqual(form.formChangesHistory);
  }

  // The next renderer config write throws in a subscriber, before the call publishes anything
  function buildFailingInConfig(questionnaire: Questionnaire) {
    const unsubscribe = rendererConfigStore.subscribe(() => {
      unsubscribe();
      throw error;
    });
    return buildForm({
      questionnaire,
      rendererConfigOptions: { hideQuestionnaireTitle: true }
    }).finally(unsubscribe);
  }

  afterEach(() => {
    rendererConfigStore.setState(configBefore, true);
  });

  test('keeps the edited form when the replacing call fails before publishing', async () => {
    const formX = await buildEditedForm();

    const aPromise = buildForm({ questionnaire: staleQ });
    await waitFor(() => expect(requestedKeys).toContain('vs-stale'));

    await expect(buildFailingInConfig(stringQuestionnaire('b-q'))).rejects.toBe(error);
    expectForm(formX);

    gates['vs-stale'].resolve(expansion);
    await expect(aPromise).resolves.toBe(false);
    expectForm(formX);
  });

  test('keeps the edited form when the third call in a chain fails before any call published', async () => {
    const formX = await buildEditedForm();

    const aPromise = buildForm({ questionnaire: staleQ });
    await waitFor(() => expect(requestedKeys).toContain('vs-stale'));
    const bPromise = buildForm({
      questionnaire: choiceQuestionnaire('b-q', 'https://example.test/vs-fresh')
    });
    await waitFor(() => expect(requestedKeys).toContain('vs-fresh'));

    await expect(buildFailingInConfig(stringQuestionnaire('c-q'))).rejects.toBe(error);
    expectForm(formX);

    gates['vs-stale'].resolve(expansion);
    gates['vs-fresh'].resolve(expansion);
    await expect(aPromise).resolves.toBe(false);
    await expect(bPromise).resolves.toBe(false);
    expectForm(formX);
  });

  test('a later build still succeeds after the edited form was kept', async () => {
    await buildEditedForm();
    const aPromise = buildForm({ questionnaire: staleQ });
    await waitFor(() => expect(requestedKeys).toContain('vs-stale'));
    await expect(buildFailingInConfig(stringQuestionnaire('b-q'))).rejects.toBe(error);
    gates['vs-stale'].resolve(expansion);
    await expect(aPromise).resolves.toBe(false);

    await expect(
      buildForm({
        questionnaire: stringQuestionnaire('c-q'),
        questionnaireResponse: response('c-qr')
      })
    ).resolves.toBe(true);
    expect(formIds()).toEqual(['c-q', 'c-qr', 'c-qr']);
    expect(questionnaireResponseStore.getState().formChangesHistory).toEqual([]);
  });

  test('leaves no mixed form when the replaced call had published its questionnaire', async () => {
    await buildEditedForm();

    // A publishes its form, then stops in its first calculation
    const aCalculation = holdNextCalculation();
    const aPromise = buildForm({
      questionnaire: { ...stringQuestionnaire('a-q'), item: [calculatedN] },
      questionnaireResponse: response('a-qr')
    });
    await waitFor(() => expect(aCalculation.held.started).toBe(true));

    await expect(buildFailingInConfig(stringQuestionnaire('b-q'))).rejects.toBe(error);
    expectNoForm();

    aCalculation.gate.resolve();
    await expect(aPromise).resolves.toBe(false);
    expectNoForm();
  });
});

describe('hooks rerendered with a new questionnaire after a completed build', () => {
  test.each(hookCases)('%s reports loading while the next build is pending', async (_, useHook) => {
    const { result, rerender } = renderHook(({ questionnaire }) => useHook(questionnaire), {
      initialProps: { questionnaire: freshQ }
    });
    const states = [result.current];
    await waitFor(() => expect(result.current).toBe(false));
    states.push(result.current);

    rerender({ questionnaire: staleQ });
    await waitFor(() => expect(requestedKeys).toContain('vs-stale'));
    states.push(result.current);

    await act(async () => {
      gates['vs-stale'].resolve(expansion);
      await waitForLatestBuild();
    });
    await waitFor(() => expect(result.current).toBe(false));
    states.push(result.current);

    expect(states).toEqual([true, false, true, false]);
    expect(questionnaireStore.getState().sourceQuestionnaire.id).toBe('stale-q');
  });

  test('useBuildForm does not keep rebuilding when given an inline context object', async () => {
    const builds = jest.spyOn(manageForm, 'buildForm');
    const { result } = renderHook(() =>
      useBuildForm({ questionnaire: freshQ, additionalContext: { key: 'value' } })
    );
    await waitFor(() => expect(result.current).toBe(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(result.current).toBe(false);
    expect(builds.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
