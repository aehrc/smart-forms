/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

/*
 * Copyright 2026 Commonwealth Scientific and Industrial Research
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

import { afterEach, describe, expect, test } from '@jest/globals';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import SmartFormsRenderer from '../components/Renderer/SmartFormsRenderer';
import { questionnaireResponseStore } from '../stores';
import { destroyForm } from '../utils/manageForm';

// jsdom does not implement ResizeObserver, required by GroupTable's useResizeColumns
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

// Issue #2228: SingleItem carries a question's child items over to its new answer, as they are nested
// within the answer (answer[].item), and never beside it in item.item.

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'active',
  item: [
    {
      linkId: 'parent',
      text: 'Parent',
      type: 'string',
      item: [{ linkId: 'child-a', text: 'Child A', type: 'string' }]
    }
  ]
};

function getParentQrItem(): QuestionnaireResponseItem | undefined {
  return questionnaireResponseStore
    .getState()
    .updatableResponse.item?.find((qrItem) => qrItem.linkId === 'parent');
}

afterEach(() => {
  cleanup();
  destroyForm();
});

describe('SingleItem keeps the child items of a question within its answer', () => {
  test('changing the answer keeps the child items within the new answer', async () => {
    const questionnaireResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        {
          linkId: 'parent',
          answer: [
            { valueString: 'p', item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }] }
          ]
        }
      ]
    };

    render(
      <SmartFormsRenderer
        questionnaire={questionnaire}
        questionnaireResponse={questionnaireResponse}
      />
    );

    const parentInput = await screen.findByDisplayValue('p');
    fireEvent.change(parentInput, { target: { value: 'q' } });

    await waitFor(() => expect(getParentQrItem()?.answer?.[0]?.valueString).toBe('q'));
    expect(getParentQrItem()?.answer?.[0]?.item).toEqual([
      { linkId: 'child-a', answer: [{ valueString: 'a' }] }
    ]);
    expect(getParentQrItem()?.item).toBeUndefined();
  });

  test('child items in item.item (from an older response) are moved within the answer', async () => {
    const questionnaireResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        {
          linkId: 'parent',
          answer: [{ valueString: 'p' }],
          item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }]
        }
      ]
    };

    render(
      <SmartFormsRenderer
        questionnaire={questionnaire}
        questionnaireResponse={questionnaireResponse}
      />
    );

    const parentInput = await screen.findByDisplayValue('p');
    fireEvent.change(parentInput, { target: { value: 'q' } });

    await waitFor(() => expect(getParentQrItem()?.answer?.[0]?.valueString).toBe('q'));
    expect(getParentQrItem()?.answer?.[0]?.item).toEqual([
      { linkId: 'child-a', answer: [{ valueString: 'a' }] }
    ]);
    expect(getParentQrItem()?.item).toBeUndefined();
  });

  test('clearing the answer keeps the child items in an answer without a value', async () => {
    const questionnaireResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        {
          linkId: 'parent',
          answer: [
            { valueString: 'p', item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }] }
          ]
        }
      ]
    };

    render(
      <SmartFormsRenderer
        questionnaire={questionnaire}
        questionnaireResponse={questionnaireResponse}
      />
    );

    const parentInput = await screen.findByDisplayValue('p');
    fireEvent.change(parentInput, { target: { value: '' } });

    await waitFor(() => expect(getParentQrItem()?.answer?.[0]?.valueString).toBeUndefined());
    expect(getParentQrItem()?.answer).toEqual([
      expect.objectContaining({ item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }] })
    ]);
  });

  test('filling in a child item before its question nests it within an answer, without item.item', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);

    const [, childInput] = await screen.findAllByRole('textbox');
    fireEvent.change(childInput, { target: { value: 'a' } });

    await waitFor(() => expect(getParentQrItem()?.answer).toHaveLength(1));
    expect(getParentQrItem()?.answer).toEqual([
      { item: [expect.objectContaining({ linkId: 'child-a', answer: [{ valueString: 'a' }] })] }
    ]);
    expect(getParentQrItem()).not.toHaveProperty('item');
  });
});
