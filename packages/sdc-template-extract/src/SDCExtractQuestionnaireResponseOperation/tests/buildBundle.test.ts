import type { Patient, QuestionnaireResponse } from 'fhir/r4';
import type { TemplateDetails } from '../interfaces/templateExtractPath.interface';
import type { TemplateExtractReference } from '../interfaces/templateExtractReference.interface';
import { buildTransactionBundle } from '../utils/buildBundle';

function buildRequest(expressions: Omit<TemplateExtractReference, 'templateId'>) {
  const patient: Patient = { resourceType: 'Patient', active: true };
  const template: TemplateDetails = {
    templateResource: patient,
    templateExtractReference: { templateId: 'patient', ...expressions },
    targetLinkId: 'version',
    targetQItem: { linkId: 'version', type: 'string' },
    targetQRItemFhirPath: "item.where(linkId='version')"
  };
  const response: QuestionnaireResponse = {
    resourceType: 'QuestionnaireResponse',
    status: 'completed',
    item: [{ id: 'v', linkId: 'version', answer: [{ valueString: '3' }] }]
  };

  const { outputBundle } = buildTransactionBundle(
    new Map([['patient', [patient]]]),
    null,
    new Map([['patient', template]]),
    { patient: [{}] },
    {},
    response
  );
  return outputBundle.entry?.[0]?.request;
}

describe('buildTransactionBundle', () => {
  it('uses the response version as the precondition for an update', () => {
    const request = buildRequest({ resourceId: "'p1'", ifMatch: `'W/"' + answer.value + '"'` });

    expect(request).toEqual({ method: 'PUT', url: 'Patient/p1', ifMatch: 'W/"3"' });
  });

  it('includes the search criteria for a conditional create', () => {
    expect(buildRequest({ ifNoneExist: "'identifier=abc'" })).toEqual({
      method: 'POST',
      url: 'Patient',
      ifNoneExist: 'identifier=abc'
    });
  });

  it('preserves ifNoneMatch and ifModifiedSince', () => {
    const request = buildRequest({
      ifNoneMatch: `'W/"2"'`,
      ifModifiedSince: '@2025-01-02T03:04:05Z'
    });

    expect(request).toMatchObject({
      ifNoneMatch: 'W/"2"',
      ifModifiedSince: '2025-01-02T03:04:05Z'
    });
  });

  it('omits empty results and non-string values, even items with an id', () => {
    const request = buildRequest({
      ifMatch: '$this',
      ifNoneMatch: "''",
      ifNoneExist: 'answer.where(value = 0).value',
      ifModifiedSince: '42'
    });

    expect(request).toEqual({ method: 'POST', url: 'Patient' });
  });
});
