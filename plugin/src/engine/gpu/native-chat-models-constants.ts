export type NativeChatModel = {
  id: string;
  label: string;
  revision: string;
  /** Qwen3.5 needs its dedicated multimodal loader; the rest use text-generation. */
  loader: 'qwen3_5' | 'text-generation';
  dtype: 'q4f16';
  /**
   * False when the model's tool-call format can't be read back from decoded
   * text (LFM2 marks calls with special tokens that decoding strips), so it is
   * offered no tools and stays a plain chat model.
   */
  tools: boolean;
  /** True for Qwen3.5: its vision encoder reads attached images. */
  images: boolean;
  /** What it is good for, shown in the install list. */
  note: string;
};

/**
 * Browser-local models are deliberately curated rather than accepting an
 * arbitrary Hub id.  Each entry is an official ONNX Community export which
 * Transformers.js can run with WebGPU, and is pinned to a reviewed revision.
 * Raw Hugging Face/PyTorch repositories cannot run in this browser runtime.
 */
export const NATIVE_CHAT_MODELS: readonly [NativeChatModel, ...NativeChatModel[]] = [
  {
    id: 'onnx-community/Qwen3.5-0.8B-ONNX',
    label: 'Qwen3.5 0.8B',
    revision: '8fe9dbe',
    loader: 'qwen3_5',
    dtype: 'q4f16',
    tools: true,
    images: true,
    note: 'the default; reads notes and images',
  },
  {
    id: 'onnx-community/Qwen3-0.6B-ONNX',
    label: 'Qwen3 0.6B · Fast',
    revision: '79346d370dfae34801d26993fda9ae2372900fd0',
    loader: 'text-generation',
    dtype: 'q4f16',
    tools: true,
    images: false,
    note: 'fastest; text only',
  },
  {
    id: 'onnx-community/Qwen2.5-Coder-0.5B-Instruct',
    label: 'Qwen2.5 Coder 0.5B',
    revision: '604bb1988ff789d5024d589c63cf9ae81c0c8ab5',
    loader: 'text-generation',
    dtype: 'q4f16',
    tools: true,
    images: false,
    note: 'for code; text only',
  },
  {
    id: 'onnx-community/LFM2-1.2B-ONNX',
    label: 'LFM2 1.2B',
    revision: 'dd095948cf23919ef2fcb635a156ce59975f35ff',
    loader: 'text-generation',
    dtype: 'q4f16',
    tools: false,
    images: false,
    note: 'plain chat; cannot open your notes itself',
  },
  {
    id: 'onnx-community/Qwen3.5-2B-ONNX',
    label: 'Qwen3.5 2B · Larger',
    revision: '315216e893038beefcc6eba41ac168913dd0d879',
    loader: 'qwen3_5',
    dtype: 'q4f16',
    tools: true,
    images: true,
    note: 'better answers, slower; reads notes and images',
  },
] as const;
