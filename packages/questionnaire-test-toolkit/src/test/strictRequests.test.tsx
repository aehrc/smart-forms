import { describe, expect, test } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { Patient, Practitioner } from 'fhir/r4';
import {
  BehavioralTestWrapper,
  createStrictRequests,
  getInputText,
  requestKey
} from '@aehrc/questionnaire-test-toolkit';
import type { BehavioralTestWrapperProps } from '@aehrc/questionnaire-test-toolkit';
import { contextQuestionnaire } from './fixtures/contextQuestionnaire';

const patient: Patient = { resourceType: 'Patient', id: 'patient-1' };
const fhirContext: BehavioralTestWrapperProps['fhirContext'] = [
  { type: 'PractitionerRole', reference: 'PractitionerRole/role-1' }
];
const user: Practitioner = {
  resourceType: 'Practitioner',
  id: 'practitioner-1',
  name: [{ family: 'Smith' }]
};
const role = {
  resourceType: 'PractitionerRole',
  id: 'role-1',
  location: [{ reference: 'Location/clinic-1' }]
};
const config = { sourceServerUrl: 'http://mock.example' };

describe('requestKey', () => {
  test('ignores parameter order but keeps every value', () => {
    expect(requestKey('Observation?code=b&patient=1&code=a')).toBe(
      requestKey('Observation?patient=1&code=a&code=b')
    );
    expect(requestKey('Observation?code=a')).not.toBe(requestKey('Observation?code=a&code=b'));
    expect(requestKey('Patient/1')).toBe('Patient/1');
  });

  test('treats a percent-encoded query the same as the raw one', () => {
    expect(
      requestKey(
        'Condition?category=http%3A%2F%2Fterminology.hl7.org%2FCodeSystem%2Fcondition-category%7Cproblem-list-item&patient=1'
      )
    ).toBe(
      requestKey(
        'Condition?patient=1&category=http://terminology.hl7.org/CodeSystem/condition-category|problem-list-item'
      )
    );
  });
});

describe('createStrictRequests', () => {
  test('answers a listed query in any parameter order and records it', async () => {
    const { fetchResourceCallback, requests } = createStrictRequests([
      ['Observation?patient=1&code=x', { resourceType: 'Bundle', type: 'searchset' }]
    ]);

    await expect(fetchResourceCallback('Observation?code=x&patient=1', config)).resolves.toEqual({
      resourceType: 'Bundle',
      type: 'searchset'
    });
    expect(requests).toEqual([
      {
        query: 'Observation?code=x&patient=1',
        sourceServerUrl: 'http://mock.example',
        matched: true
      }
    ]);
  });

  test('rejects and records a query that is not listed, including one with an extra parameter', async () => {
    const { fetchResourceCallback, requests } = createStrictRequests([['Patient/1', patient]]);

    await expect(fetchResourceCallback('Patient/1?_elements=id', config)).rejects.toThrow(
      'Unexpected request (http://mock.example): Patient/1?_elements=id'
    );
    expect(requests).toEqual([
      { query: 'Patient/1?_elements=id', sourceServerUrl: 'http://mock.example', matched: false }
    ]);
  });

  test('rejects the same parameters on a different resource type', async () => {
    const { fetchResourceCallback } = createStrictRequests([['Condition?patient=1', {}]]);

    await expect(fetchResourceCallback('ConditionHistory?patient=1', config)).rejects.toThrow(
      'Unexpected request (http://mock.example): ConditionHistory?patient=1'
    );
  });

  test('throws when the same query is listed twice', () => {
    expect(() =>
      createStrictRequests([
        ['Observation?a=1&b=2', {}],
        ['Observation?b=2&a=1', {}]
      ])
    ).toThrow('Duplicate request fixture: Observation?b=2&a=1');
  });

  test('returns a fresh copy each time, so fixtures cannot be changed through a response', async () => {
    const fixture = { resourceType: 'Patient', id: 'p' };
    const { fetchResourceCallback } = createStrictRequests([['Patient/p', fixture]]);

    const first = await fetchResourceCallback('Patient/p', config);
    first.id = 'changed';

    expect(await fetchResourceCallback('Patient/p', config)).toEqual({
      resourceType: 'Patient',
      id: 'p'
    });
    expect(fixture.id).toBe('p');
  });
});

describe('createStrictRequests with BehavioralTestWrapper', () => {
  test('serves population and records each request once', async () => {
    const { fetchResourceCallback, requests } = createStrictRequests([
      ['PractitionerRole/role-1', role]
    ]);

    const { container } = render(
      <BehavioralTestWrapper
        questionnaire={contextQuestionnaire}
        patient={patient}
        user={user}
        fhirContext={fhirContext}
        fetchResourceCallback={fetchResourceCallback}
      />
    );

    await waitFor(async () => {
      expect(await getInputText(container, 'Role calc')).toBe('Location/clinic-1');
    });
    expect(requests).toEqual([
      { query: 'PractitionerRole/role-1', sourceServerUrl: 'http://mock.example', matched: true }
    ]);
  });

  test('an unexpected request fails initialisation visibly', async () => {
    const { fetchResourceCallback, requests } = createStrictRequests([]);

    const { container } = render(
      <BehavioralTestWrapper
        questionnaire={contextQuestionnaire}
        patient={patient}
        user={user}
        fhirContext={fhirContext}
        fetchResourceCallback={fetchResourceCallback}
      />
    );

    const error = await waitFor(() => {
      const element = container.querySelector('[data-testid="toolkit-init-error"]');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    expect(error.textContent).toContain(
      'Unexpected request (http://mock.example): PractitionerRole/role-1'
    );
    expect(requests.filter((request) => !request.matched)).toHaveLength(1);
  });
});
