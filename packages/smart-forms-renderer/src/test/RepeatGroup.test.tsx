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
import { configure, fireEvent, render, waitFor, within } from '@testing-library/react';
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

// nanoid is mocked to a constant globally - ids must be distinct here, including the ids of
// repeat group instances and calculated answers
jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

import SmartFormsRenderer from '../components/Renderer/SmartFormsRenderer';
import { questionnaireResponseStore } from '../stores';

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
    {
      linkId: 'repeat-group',
      type: 'group',
      text: 'Repeat group',
      repeats: true,
      item: [
        { linkId: 'note', type: 'string', text: 'Note' },
        {
          linkId: 'calc-in-group',
          type: 'string',
          text: 'Calculated in group',
          readOnly: true,
          extension: calculatedFromSource
        },
        {
          linkId: 'editable-calc-in-group',
          type: 'string',
          text: 'Editable calculated in group',
          extension: calculatedFromSource
        }
      ]
    },
    { linkId: 'other', type: 'string', text: 'Other' }
  ]
};

function inputsOf(linkId: string): (HTMLInputElement | HTMLTextAreaElement)[] {
  return Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      `[data-linkid="${linkId}"] input, [data-linkid="${linkId}"] textarea:not([aria-hidden])`
    )
  );
}

function inputValues(linkId: string): string[] {
  return inputsOf(linkId).map((input) => input.value);
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function repeatGroupBox(): HTMLElement {
  const box = document.querySelector<HTMLElement>('[data-test="q-group-repeat-box"]');
  if (!box) {
    throw new Error('No repeat group');
  }
  return box;
}

function addItemButton(): HTMLButtonElement {
  return within(repeatGroupBox()).getByRole('button', { name: /add item/i }) as HTMLButtonElement;
}

// The tooltip's wrapper span has the same label, so take the buttons themselves
function removeButtons(): HTMLButtonElement[] {
  return within(repeatGroupBox())
    .getAllByRole('button', { name: /remove item/i })
    .filter((element): element is HTMLButtonElement => element instanceof HTMLButtonElement);
}

function storeInstances(): QuestionnaireResponseItem[] {
  return (
    questionnaireResponseStore
      .getState()
      .updatableResponse.item?.filter((item) => item.linkId === 'repeat-group') ?? []
  );
}

function storeInstanceIds(): (string | undefined)[] {
  return storeInstances().map((instance) => instance.id);
}

// The value of the given child item in each instance in the store, '' if it has none
function storeValues(linkId: string): string[] {
  return storeInstances().map(
    (instance) =>
      instance.item?.find((item) => item.linkId === linkId)?.answer?.[0]?.valueString ?? ''
  );
}

// Wait for the source to be in the store, so the next change is not built from a response without it
async function typeSource(value: string) {
  typeInto(inputsOf('source')[0], value);
  await waitFor(() =>
    expect(
      questionnaireResponseStore
        .getState()
        .updatableResponse.item?.find((item) => item.linkId === 'source')?.answer?.[0]?.valueString
    ).toBe(value)
  );
}

// Fill in the note of each instance, adding an instance for each value after the first
async function fillNotes(values: string[]) {
  for (const [index, value] of values.entries()) {
    if (index > 0) {
      fireEvent.click(addItemButton());
      await waitFor(() => expect(inputsOf('note')).toHaveLength(index + 1));
    }
    typeInto(inputsOf('note')[index], value);
    await waitFor(() => expect(storeValues('note')).toEqual(values.slice(0, index + 1)));
  }
}

describe('RepeatGroup', () => {
  test('a RepeatGroup instance shows its calculated answers each time the source changes', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    // Calculations do not create instances - the blank instance gets the value once it is filled in
    await typeSource('abc');
    typeInto(inputsOf('other')[0], 'something else');
    await waitFor(() =>
      expect(
        questionnaireResponseStore
          .getState()
          .updatableResponse.item?.find((item) => item.linkId === 'other')?.answer?.[0]?.valueString
      ).toBe('something else')
    );
    expect(storeInstances()).toEqual([]);
    expect(inputValues('calc-in-group')).toEqual(['']);

    typeInto(inputsOf('note')[0], 'first');
    await waitFor(() => expect(storeValues('calc-in-group')).toEqual(['abc']));
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['abc']));

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(storeValues('calc-in-group')).toEqual(['xyz']));
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['xyz']));
  });

  test('editing an instance keeps its calculated answer', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first']);
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['abc']));

    typeInto(inputsOf('note')[0], 'first edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['first edited']));
    expect(storeValues('calc-in-group')).toEqual(['abc']);
    expect(inputValues('calc-in-group')).toEqual(['abc']);

    // And again after the calculated value changes
    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['xyz']));
    typeInto(inputsOf('note')[0], 'first edited again');
    await waitFor(() => expect(storeValues('note')).toEqual(['first edited again']));
    expect(storeValues('calc-in-group')).toEqual(['xyz']);
    expect(inputValues('calc-in-group')).toEqual(['xyz']);
  });

  test('every instance shows the calculated answer, and editing one keeps the others', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first', 'second']);
    const ids = storeInstanceIds();

    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeValues('calc-in-group')).toEqual(['abc', 'abc']));
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['abc', 'abc']));

    typeInto(inputsOf('note')[1], 'second edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'second edited']));
    expect(storeValues('calc-in-group')).toEqual(['abc', 'abc']);
    expect(inputValues('note')).toEqual(['first', 'second edited']);
    expect(inputValues('calc-in-group')).toEqual(['abc', 'abc']);
    expect(storeInstanceIds()).toEqual(ids);
  });

  test('an instance added after the source changed gets the calculated answer', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first']);
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['abc']));

    fireEvent.click(addItemButton());
    await waitFor(() => expect(inputsOf('note')).toHaveLength(2));
    typeInto(inputsOf('note')[1], 'second');
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'second']));

    await waitFor(() => expect(storeValues('calc-in-group')).toEqual(['abc', 'abc']));
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['abc', 'abc']));
  });

  test('a calculated answer the user cleared in an instance stays cleared until the value changes', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await typeSource('abc');
    await fillNotes(['first']);
    await waitFor(() => expect(inputValues('editable-calc-in-group')).toEqual(['abc']));

    typeInto(inputsOf('editable-calc-in-group')[0], '');
    await waitFor(() => expect(storeValues('editable-calc-in-group')).toEqual(['']));

    // An unrelated change, then a new instance - only the new instance gets the value
    typeInto(inputsOf('other')[0], 'something else');
    fireEvent.click(addItemButton());
    await waitFor(() => expect(inputsOf('note')).toHaveLength(2));
    typeInto(inputsOf('note')[1], 'second');
    await waitFor(() => expect(storeValues('editable-calc-in-group')).toEqual(['', 'abc']));
    await waitFor(() => expect(inputValues('editable-calc-in-group')).toEqual(['', 'abc']));

    // A new value is written into every instance
    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(storeValues('editable-calc-in-group')).toEqual(['xyz', 'xyz']));
    await waitFor(() => expect(inputValues('editable-calc-in-group')).toEqual(['xyz', 'xyz']));
  });

  test('editing two instances in quick succession keeps both changes', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first', 'second']);
    const ids = storeInstanceIds();

    // Both changes are sent after the fields' debounce, by handlers from the same render
    fireEvent.change(inputsOf('note')[0], { target: { value: 'first edited' } });
    fireEvent.change(inputsOf('note')[1], { target: { value: 'second edited' } });

    await waitFor(() => expect(storeValues('note')).toEqual(['first edited', 'second edited']));
    expect(inputValues('note')).toEqual(['first edited', 'second edited']);
    expect(storeInstanceIds()).toEqual(ids);
  });

  test('an added blank instance stays when another item changes the response', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first']);
    fireEvent.click(addItemButton());
    await waitFor(() => expect(inputsOf('note')).toHaveLength(2));
    expect(addItemButton().disabled).toBe(true);

    typeInto(inputsOf('other')[0], 'something else');
    await waitFor(() =>
      expect(
        questionnaireResponseStore
          .getState()
          .updatableResponse.item?.find((item) => item.linkId === 'other')?.answer?.[0]?.valueString
      ).toBe('something else')
    );

    expect(inputValues('note')).toEqual(['first', '']);
    expect(storeValues('note')).toEqual(['first']);

    // The blank instance can then be filled in
    typeInto(inputsOf('note')[1], 'second');
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'second']));
    expect(inputValues('note')).toEqual(['first', 'second']);
  });

  test('removing an instance removes its answers and keeps the other instances', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first', 'second', 'third']);
    const [firstId, , thirdId] = storeInstanceIds();

    fireEvent.click(removeButtons()[1]);
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'third']));
    expect(storeInstanceIds()).toEqual([firstId, thirdId]);
    await waitFor(() => expect(inputValues('note')).toEqual(['first', 'third']));

    // The remaining instances can still be edited
    typeInto(inputsOf('note')[1], 'third edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'third edited']));
    expect(storeInstanceIds()).toEqual([firstId, thirdId]);
  });

  test('clearing the only answer in an instance removes the instance', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    await fillNotes(['first', 'second']);

    typeInto(inputsOf('note')[0], '');
    await waitFor(() => expect(storeValues('note')).toEqual(['second']));
    await waitFor(() => expect(inputValues('note')).toEqual(['second']));
  });

  test('a RepeatGroup loaded from a saved response can be edited, added to and removed from', async () => {
    const savedResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        { linkId: 'source', answer: [{ valueString: 'abc' }] },
        {
          linkId: 'repeat-group',
          item: [
            { linkId: 'note', answer: [{ valueString: 'saved 1' }] },
            { linkId: 'calc-in-group', answer: [{ valueString: 'abc' }] }
          ]
        },
        {
          linkId: 'repeat-group',
          item: [
            { linkId: 'note', answer: [{ valueString: 'saved 2' }] },
            { linkId: 'calc-in-group', answer: [{ valueString: 'abc' }] }
          ]
        }
      ]
    };

    render(
      <SmartFormsRenderer questionnaire={questionnaire} questionnaireResponse={savedResponse} />
    );
    await waitFor(() => expect(inputValues('note')).toEqual(['saved 1', 'saved 2']));
    expect(inputValues('calc-in-group')).toEqual(['abc', 'abc']);

    typeInto(inputsOf('note')[0], 'saved 1 edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['saved 1 edited', 'saved 2']));
    expect(storeValues('calc-in-group')).toEqual(['abc', 'abc']);

    fireEvent.click(addItemButton());
    await waitFor(() => expect(inputsOf('note')).toHaveLength(3));
    typeInto(inputsOf('note')[2], 'new');
    await waitFor(() => expect(storeValues('note')).toEqual(['saved 1 edited', 'saved 2', 'new']));

    fireEvent.click(removeButtons()[0]);
    await waitFor(() => expect(storeValues('note')).toEqual(['saved 2', 'new']));
    await waitFor(() => expect(inputValues('note')).toEqual(['saved 2', 'new']));

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('calc-in-group')).toEqual(['xyz', 'xyz']));
    expect(storeValues('note')).toEqual(['saved 2', 'new']);
  });
});
