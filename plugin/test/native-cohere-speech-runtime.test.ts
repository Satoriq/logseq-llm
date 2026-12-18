import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cohereDecoderPromptIds, cohereV1ConfigFields } from '../src/engine/gpu/native-cohere-speech-runtime.ts';
import { COHERE_DECODER_PROMPT } from '../src/engine/speech/cohere-speech-constants.ts';

/** The parts of Nano's config.json at the pinned commit that the adaptation reads. */
const NANO_CONFIG = {
  model_type: 'cohere_asr_v2',
  decoder_config: {
    hidden_size: 1024,
    num_hidden_layers: 4,
    num_attention_heads: 8,
    num_key_value_heads: 4,
    head_dim: 128,
    vocab_size: 16384,
  },
};

test('Nano runs on the first Cohere classes with its decoder sizes at the top level', () => {
  assert.deepEqual(cohereV1ConfigFields(NANO_CONFIG), {
    model_type: 'cohere_asr',
    num_hidden_layers: 4,
    num_attention_heads: 8,
    num_key_value_heads: 4,
    hidden_size: 1024,
    head_dim: 128,
  });
});

test('a config without the decoder sizes is refused rather than loaded half-configured', () => {
  assert.throws(() => cohereV1ConfigFields({ model_type: 'cohere_asr_v2' }), /no decoder_config/u);
  assert.throws(
    () => cohereV1ConfigFields({ decoder_config: { ...NANO_CONFIG.decoder_config, head_dim: undefined } }),
    /lacks head_dim/u,
  );
});

test('the decoder prompt becomes int64 ids, and a token missing from the vocabulary stops the load', () => {
  const ids = COHERE_DECODER_PROMPT.map((_, index) => 13_760 + index);
  assert.deepEqual([...cohereDecoderPromptIds(ids)], ids.map(BigInt));
  assert.throws(() => cohereDecoderPromptIds([...ids.slice(1), undefined]), /lacks a token/u);
  assert.throws(() => cohereDecoderPromptIds(ids.slice(1)), /lacks a token/u);
});
