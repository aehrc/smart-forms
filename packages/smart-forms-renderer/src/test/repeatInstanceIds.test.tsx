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

import { describe, expect, jest, test } from '@jest/globals';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Questionnaire, QuestionnaireResponse, QuestionnaireResponseItem } from 'fhir/r4';
import React from 'react';

// react-markdown, react-dnd and react-dnd-html5-backend are ESM-only and cannot be transformed by ts-jest
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: (props: { children?: React.ReactNode }) => <>{props.children}</>
}));
jest.mock('react-dnd', () => ({
  __esModule: true,
  useDrop: () => [{ isOver: false, canDrop: false }, jest.fn()]
}));
jest.mock('react-dnd-html5-backend', () => ({
  __esModule: true,
  NativeTypes: { FILE: '__NATIVE_FILE__' }
}));

// nanoid is mocked to a constant globally - ids must be distinct here
jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

import SmartFormsRenderer from '../components/Renderer/SmartFormsRenderer';
import { questionnaireResponseStore } from '../stores';
import { getResponse } from '../utils';

// The whole form renders for each test, which is slow when the full suite runs in parallel.
configure({ asyncUtilTimeout: 5000 });
jest.setTimeout(30000);

global.ResizeObserver =
  global.ResizeObserver ||
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

// jsdom does not implement matchMedia, required by MUI useMediaQuery
window.matchMedia =
  window.matchMedia ||
  ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn()
    }) as unknown as MediaQueryList);

const calculatedFromSource = [
  {
    url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
    valueExpression: {
      language: 'text/fhirpath',
      expression: "%resource.item.where(linkId='source').answer.value"
    }
  }
];

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'draft',
  item: [
    { linkId: 'source', type: 'string', text: 'Source' },
    { linkId: 'repeat-question', type: 'string', text: 'Repeat question', repeats: true },
    {
      linkId: 'repeat-group',
      type: 'group',
      text: 'Repeat group',
      repeats: true,
      item: [
        { linkId: 'group-note', type: 'string', text: 'Note' },
        {
          linkId: 'group-calc',
          type: 'string',
          text: 'Calculated',
          readOnly: true,
          extension: calculatedFromSource
        }
      ]
    },
    {
      linkId: 'group-table',
      type: 'group',
      text: 'Group table',
      repeats: true,
      extension: [
        {
          url: 'http://hl7.org/fhir/StructureDefinition/questionnaire-itemControl',
          valueCodeableConcept: {
            coding: [{ system: 'http://hl7.org/fhir/questionnaire-item-control', code: 'gtable' }]
          }
        }
      ],
      item: [
        { linkId: 'table-note', type: 'string', text: 'Note' },
        {
          linkId: 'table-calc',
          type: 'string',
          text: 'Calculated',
          readOnly: true,
          extension: calculatedFromSource
        }
      ]
    }
  ]
};

const noteInstance = (linkId: string, noteLinkId: string, note: string) => ({
  linkId,
  item: [{ linkId: noteLinkId, answer: [{ valueString: note }] }]
});

// A saved response without any ids, as another system would send it
const savedResponse: QuestionnaireResponse = {
  resourceType: 'QuestionnaireResponse',
  status: 'in-progress',
  item: [
    { linkId: 'repeat-question', answer: [{ valueString: 'a' }, { valueString: 'b' }] },
    noteInstance('repeat-group', 'group-note', 'g1'),
    noteInstance('repeat-group', 'group-note', 'g2'),
    noteInstance('group-table', 'table-note', 't1'),
    noteInstance('group-table', 'table-note', 't2')
  ]
};

function inputsOf(linkId: string): (HTMLInputElement | HTMLTextAreaElement)[] {
  return Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      `[data-linkid="${linkId}"] input, [data-linkid="${linkId}"] textarea:not([aria-hidden])`
    )
  );
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

// The repeat question has an "Add Item" button too - take the first one after the given element
function addItemButtonAfter(element: Element): HTMLElement {
  const button = screen
    .getAllByRole('button', { name: /add item/i })
    .find((button) => element.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (!button) {
    throw new Error('No "Add Item" button found');
  }
  return button;
}

function storeItems(
  linkId: string,
  response: QuestionnaireResponse = questionnaireResponseStore.getState().updatableResponse
): QuestionnaireResponseItem[] {
  return (response.item ?? []).filter((item) => item.linkId === linkId);
}

function childStrings(instance: QuestionnaireResponseItem, linkId: string): string[] {
  return (instance.item ?? [])
    .filter((item) => item.linkId === linkId)
    .flatMap((item) => item.answer?.map((answer) => answer.valueString ?? '') ?? []);
}

// Ids of every repeat instance and repeating answer, e.g. { 'repeat-group': [id1, id2], ... }
function repeatIds(response?: QuestionnaireResponse) {
  return {
    'repeat-question': storeItems('repeat-question', response)[0]?.answer?.map(
      (answer) => answer.id
    ),
    'repeat-group': storeItems('repeat-group', response).map((item) => item.id),
    'group-table': storeItems('group-table', response).map((item) => item.id)
  };
}

describe('repeat instance ids', () => {
  test('instances get ids on load, and keep them through edits and calculations', async () => {
    // Record the ids at every store update while the form loads
    const idsDuringLoad: ReturnType<typeof repeatIds>[] = [];
    const unsubscribe = questionnaireResponseStore.subscribe((state) => {
      if (state.updatableResponse.item?.length) {
        idsDuringLoad.push(repeatIds(state.updatableResponse));
      }
    });

    render(
      <SmartFormsRenderer questionnaire={questionnaire} questionnaireResponse={savedResponse} />
    );
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));
    unsubscribe();

    const idsOnLoad = repeatIds();
    expect(idsOnLoad['repeat-question']).toHaveLength(2);
    expect(idsOnLoad['repeat-group']).toHaveLength(2);
    expect(idsOnLoad['group-table']).toHaveLength(2);
    for (const id of Object.values(idsOnLoad).flat()) {
      expect(id).toEqual(expect.any(String));
    }

    // The ids never changed while loading - the initial update kept the ids the store assigned
    expect(idsDuringLoad.length).toBeGreaterThan(0);
    for (const ids of idsDuringLoad) {
      expect(ids).toEqual(idsOnLoad);
    }

    // The source response is kept as it was given, without internal ids
    expect(JSON.stringify(questionnaireResponseStore.getState().sourceResponse)).not.toMatch(
      /-repeat-/
    );

    // Edit an instance of each repeat type, one update at a time
    typeInto(inputsOf('repeat-question')[1], 'b edited');
    await waitFor(() =>
      expect(storeItems('repeat-question')[0].answer?.[1].valueString).toBe('b edited')
    );
    typeInto(inputsOf('group-note')[1], 'g2 edited');
    await waitFor(() =>
      expect(childStrings(storeItems('repeat-group')[1], 'group-note')).toEqual(['g2 edited'])
    );
    typeInto(inputsOf('table-note')[1], 't2 edited');
    await waitFor(() =>
      expect(childStrings(storeItems('group-table')[1], 'table-note')).toEqual(['t2 edited'])
    );
    expect(repeatIds()).toEqual(idsOnLoad);

    // A calculation writes into every instance
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() =>
      expect(storeItems('group-table').map((item) => childStrings(item, 'table-calc'))).toEqual([
        ['abc'],
        ['abc']
      ])
    );
    expect(storeItems('repeat-group').map((item) => childStrings(item, 'group-calc'))).toEqual([
      ['abc'],
      ['abc']
    ]);
    expect(repeatIds()).toEqual(idsOnLoad);

    // The ids are internal and are not in the response returned to host apps
    expect(JSON.stringify(getResponse())).not.toMatch(/-repeat-/);
  });

  test('a non-repeating gtable item does not get an id', async () => {
    const nonRepeatingTable: Questionnaire = {
      resourceType: 'Questionnaire',
      status: 'draft',
      item: [{ ...(questionnaire.item?.[3] ?? { linkId: '', type: 'group' }), repeats: false }]
    };

    render(<SmartFormsRenderer questionnaire={nonRepeatingTable} />);
    await waitFor(() => expect(inputsOf('table-note')).toHaveLength(1));

    typeInto(inputsOf('table-note')[0], 'note');
    await waitFor(() =>
      expect(childStrings(storeItems('group-table')[0], 'table-note')).toEqual(['note'])
    );
    expect(storeItems('group-table')[0].id).toBeUndefined();
  });

  test('a new instance gets one id that it keeps while it is edited', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    typeInto(inputsOf('group-note')[0], 'first');
    await waitFor(() => expect(storeItems('repeat-group')).toHaveLength(1));
    const [firstId] = repeatIds()['repeat-group'];
    expect(firstId).toEqual(expect.any(String));

    fireEvent.click(addItemButtonAfter(inputsOf('group-note')[0]));
    await waitFor(() => expect(inputsOf('group-note')).toHaveLength(2));

    typeInto(inputsOf('group-note')[1], 'second');
    await waitFor(() => expect(storeItems('repeat-group')).toHaveLength(2));
    const [, secondId] = repeatIds()['repeat-group'];
    expect(secondId).toEqual(expect.any(String));
    expect(secondId).not.toBe(firstId);

    typeInto(inputsOf('group-note')[1], 'second edited');
    await waitFor(() =>
      expect(childStrings(storeItems('repeat-group')[1], 'group-note')).toEqual(['second edited'])
    );
    expect(repeatIds()['repeat-group']).toEqual([firstId, secondId]);
  });

  test('a new repeating question answer gets one id that it keeps while it is edited', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(1));

    typeInto(inputsOf('repeat-question')[0], 'first');
    await waitFor(() => expect(repeatIds()['repeat-question']).toHaveLength(1));
    const [firstId] = repeatIds()['repeat-question'] ?? [];
    expect(firstId).toEqual(expect.any(String));

    fireEvent.click(addItemButtonAfter(inputsOf('repeat-question')[0]));
    await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(2));

    typeInto(inputsOf('repeat-question')[1], 'second');
    await waitFor(() => expect(repeatIds()['repeat-question']).toHaveLength(2));
    const [, secondId] = repeatIds()['repeat-question'] ?? [];
    expect(secondId).toEqual(expect.any(String));
    expect(secondId).not.toBe(firstId);

    typeInto(inputsOf('repeat-question')[1], 'second edited');
    await waitFor(() =>
      expect(storeItems('repeat-question')[0].answer?.[1].valueString).toBe('second edited')
    );
    expect(repeatIds()['repeat-question']).toEqual([firstId, secondId]);
  });
});
