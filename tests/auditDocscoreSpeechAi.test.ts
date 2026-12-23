import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { applyDictationCommands } from '../src/editors/doc/useSpeech';
import { claudeFailure } from '../src/editors/doc/ai';

test('dictation turns spoken punctuation names into one mark each', () => {
  assert.equal(applyDictationCommands('xin chào dấu chấm than'), 'xin chào!');
  assert.equal(applyDictationCommands('bạn khỏe không dấu chấm hỏi'), 'bạn khỏe không?');
  assert.equal(applyDictationCommands('một dấu phẩy hai dấu chấm'), 'một, hai.');
  assert.equal(applyDictationCommands('ví dụ dấu hai chấm'), 'ví dụ:');
  assert.equal(applyDictationCommands('một dấu chấm phẩy hai'), 'một; hai');
});

test('stopping a Claude request is an AbortError, not a failure message', () => {
  const error = claudeFailure(Anthropic, new Anthropic.APIUserAbortError());
  assert.equal((error as Error).name, 'AbortError');
  const controller = new AbortController();
  controller.abort();
  assert.equal((claudeFailure(Anthropic, new Error('socket hang up'), controller.signal) as Error).name, 'AbortError');
});

test('Claude failures keep their Vietnamese messages', () => {
  const headers = new Headers();
  const auth = claudeFailure(Anthropic, new Anthropic.AuthenticationError(401, undefined, 'bad key', headers)) as Error;
  assert.match(auth.message, /API key Claude không hợp lệ/);
  const other = new Error('boom');
  assert.equal(claudeFailure(Anthropic, other), other);
});

import { thesaurusLookup } from '../src/editors/doc/reviewThesaurus';

test('thesaurus lookup ignores names inherited from Object.prototype', () => {
  assert.equal(thesaurusLookup('constructor'), null);
  assert.equal(thesaurusLookup('__proto__'), null);
  assert.ok(Array.isArray(thesaurusLookup('manager')));
});
