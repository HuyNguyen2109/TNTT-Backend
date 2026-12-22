import { describe, expect, it } from 'vitest';
import { extractBearerToken } from '../../src/middlewares/auth.middleware';

describe('extractBearerToken', () => {
  it.each<[string, string]>([
    ['Bearer abc123', 'abc123'],
    ['bearer abc123', 'abc123'],
    ['BEARER abc123', 'abc123'],
    ['Bearer   abc123  ', 'abc123'],
    ['bEaReR\tabc123', 'abc123'],
  ])('parses %j as %j', (header, expected) => {
    expect(extractBearerToken(header)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    'Bearer',
    'Bearer ',
    'Bearer    ',
    'Basic abc123',
    'Token abc123',
    'Bearer two tokens',
    'Bearer\t',
  ])('rejects malformed header %j', (header) => {
    expect(extractBearerToken(header)).toBeNull();
  });
});
