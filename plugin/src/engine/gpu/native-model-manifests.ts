/**
 * Every file transformers.js may fetch for each browser-local model, pinned to
 * the full commit behind its revision, with byte size and SHA-256. Weights and
 * large tokenizers are Git LFS objects, whose SHA-256 the Hugging Face API
 * reports; the small JSON/Jinja files were downloaded once and hashed when this
 * list was generated (2026-12-07). A file not listed here is never fetched.
 */
export type NativeModelFile = { path: string; size: number; sha256: string };
export type NativeModelManifest = { id: string; revision: string; commit: string; files: readonly NativeModelFile[] };

export const NATIVE_MODEL_MANIFESTS: readonly NativeModelManifest[] = [
  {
    id: "onnx-community/Qwen3-Embedding-0.6B-ONNX",
    revision: "36a6d64",
    commit: "36a6d64df353f12d110c1622d9a565f448850559",
    files: [
      { path: "chat_template.jinja", size: 4116, sha256: "87a2728cb8dc9fe424d624542f6060ec05a1d285ebbec578bb078900e33396b5" },
      { path: "config.json", size: 1582, sha256: "bb0006f419700fee4fb5505d7bb61c316f8b1d17f3cdc5e01bb3e8ad0c347b9a" },
      { path: "generation_config.json", size: 122, sha256: "fee0047318130fedb7890a7b15731699a022bb918432b4be2a795e7ccfda7f73" },
      { path: "onnx/model_q4f16.onnx", size: 567458583, sha256: "7f9ebb9a77c428f2b4c2d8ed8a2ee64f292a0b1ce7a3f027ccaaef150ef7bdd1" },
      { path: "tokenizer.json", size: 9117040, sha256: "e7a95fce95bf5b0946d0ddb3f9d7caa030b7e850bbe92b0edb26bcf563e9f3d5" },
      { path: "tokenizer_config.json", size: 9705, sha256: "b0a8115cf05a7002cbe2575058c0139c1dee3f06f221c05717c3444947d78b9f" },
    ],
  },
  {
    id: "onnx-community/Qwen3.5-0.8B-ONNX",
    revision: "8fe9dbe",
    commit: "8fe9dbe3fb39fe902e18df9be84b6a0ac77ae0f6",
    files: [
      { path: "chat_template.jinja", size: 7755, sha256: "273d8e0e683b885071fb17e08d71e5f2a5ddfb5309756181681de4f5a1822d80" },
      { path: "config.json", size: 2849, sha256: "36fed6a902ccd06ef19a452bd5a0750bd88fe347d06ab75ef515615bac5b296d" },
      { path: "generation_config.json", size: 248, sha256: "dc0cbe66543f310896469b7b1448af792f403293a1080baaf04d586c57b23e48" },
      { path: "onnx/decoder_model_merged_q4.onnx", size: 876359, sha256: "cfb338c5112e11e2a123d6d03d8870cd800883ee333ec0a25289482b609a16f8" },
      { path: "onnx/decoder_model_merged_q4.onnx_data", size: 485425152, sha256: "fb38200610a2206aa4c10f4c5f41c08107e2b0b44968166943b3937a1eb11f84" },
      { path: "onnx/embed_tokens_q4.onnx", size: 857, sha256: "8773dcf4858f855bfce13def4356ca17e0bc516a477154496b6ffb6dd6d084dc" },
      { path: "onnx/embed_tokens_q4.onnx_data", size: 162897920, sha256: "9210b1d26eb14136d3522584d17da14cc5f4b82b6f5607e6d80d59424a8cbe99" },
      { path: "onnx/vision_encoder_fp16.onnx", size: 187052, sha256: "eaf24c4d6e512300d6d8d47dc96ce144e2a2ed334b5e58f3463c6a284ac53a4a" },
      { path: "onnx/vision_encoder_fp16.onnx_data", size: 204798464, sha256: "83a2b4babd9a146dd28cb925609413422f0ba0f47474c3e4704620f1190fbd25" },
      { path: "preprocessor_config.json", size: 336, sha256: "6a970fd06f30e6943b3e2c14d5d3b42d49b06cf99b99103d56689bef462d90f8" },
      { path: "processor_config.json", size: 1300, sha256: "14932921ca485d458a04dafd8069fbb0a4505622a48208d19ed247115801385b" },
      { path: "tokenizer.json", size: 19226111, sha256: "89da80cc6689bef4d90cc1028249436975ffb0814618f1d93c65310e05801a9b" },
      { path: "tokenizer_config.json", size: 10069, sha256: "5dcac2c1306b11d1e18ec4c024a174bded2ca3178ce87b0aa590711696407f3d" },
    ],
  },
  {
    id: "onnx-community/Qwen3-0.6B-ONNX",
    revision: "79346d370dfae34801d26993fda9ae2372900fd0",
    commit: "79346d370dfae34801d26993fda9ae2372900fd0",
    files: [
      { path: "chat_template.jinja", size: 4116, sha256: "87a2728cb8dc9fe424d624542f6060ec05a1d285ebbec578bb078900e33396b5" },
      { path: "config.json", size: 912, sha256: "8a04114ba59cc42b47d804d35d1d5c61d746ae4634f41f796768c6e302d39b9e" },
      { path: "generation_config.json", size: 219, sha256: "9e9e031ae8bca36eefcdcdd0b35d83c61baa01e31d68d5f5a961c9ca1a4b95bf" },
      { path: "onnx/model_q4f16.onnx", size: 569789750, sha256: "9e33a5911974174761d0dfdcc0bec975d9c45af0eae5e9eb647b8ba9442a8f91" },
      { path: "tokenizer.json", size: 9117040, sha256: "e7a95fce95bf5b0946d0ddb3f9d7caa030b7e850bbe92b0edb26bcf563e9f3d5" },
      { path: "tokenizer_config.json", size: 10369, sha256: "7c5194eecfd95a4dcbd6b4b502af785d2541fd65a388d1cae7ad43693c67b802" },
    ],
  },
  {
    id: "onnx-community/Qwen2.5-Coder-0.5B-Instruct",
    revision: "604bb1988ff789d5024d589c63cf9ae81c0c8ab5",
    commit: "604bb1988ff789d5024d589c63cf9ae81c0c8ab5",
    files: [
      { path: "config.json", size: 916, sha256: "0cc602159ab086bffa8500296b95f067dfc6b690863f7393b3ac5c82137c059b" },
      { path: "generation_config.json", size: 243, sha256: "519a8db66fcfd0d18731eb75169ff8393a6f9c479fd50142fb5ee2580bb9ae64" },
      { path: "onnx/model_q4f16.onnx", size: 554935833, sha256: "60c076ac0d3910881fe0cad75997e803459a5f71bb74bcbcd82407ef83db7ba0" },
      { path: "tokenizer.json", size: 11421896, sha256: "9c5ae00e602b8860cbd784ba82a8aa14e8feecec692e7076590d014d7b7fdafa" },
      { path: "tokenizer_config.json", size: 7849, sha256: "6a14243f0ae04884e597b3f032c05e15de9f417318fdcac24ab4e2680e691430" },
    ],
  },
  {
    id: "onnx-community/LFM2-1.2B-ONNX",
    revision: "dd095948cf23919ef2fcb635a156ce59975f35ff",
    commit: "dd095948cf23919ef2fcb635a156ce59975f35ff",
    files: [
      { path: "chat_template.jinja", size: 1349, sha256: "2294f49b51a0b9a1b0194add3f124237b5bd986599f43180eec49bba4de01365" },
      { path: "config.json", size: 1528, sha256: "a8cdd73559adab4e868cd985119fea0f1957a20023a258a7c54c3e831d1b0450" },
      { path: "generation_config.json", size: 136, sha256: "1be9f5bf1f044d6ce4ec91376c2bc14337078e1260a0ba56ff507c0c25ef1902" },
      { path: "onnx/model_q4f16.onnx", size: 183108, sha256: "2fac6f754129621cb12bf4912705da48eeed8807432eaa80c73ed003ccda182d" },
      { path: "onnx/model_q4f16.onnx_data", size: 760279040, sha256: "1adff544de9b1fbfcc8b49a5e87974d333f47182db2c650ae326f7c85498e48f" },
      { path: "tokenizer.json", size: 3296940, sha256: "bec04fe03d27dbcb6276b46e7d2325433323a8132a2f0404ea6bbf98250a9211" },
      { path: "tokenizer_config.json", size: 93557, sha256: "1635881015705807ba0fb6510d77a42e53fc041f4de12bb801f1685a62b7220d" },
    ],
  },
  {
    id: "onnx-community/Qwen3.5-2B-ONNX",
    revision: "315216e893038beefcc6eba41ac168913dd0d879",
    commit: "315216e893038beefcc6eba41ac168913dd0d879",
    files: [
      { path: "chat_template.jinja", size: 7755, sha256: "273d8e0e683b885071fb17e08d71e5f2a5ddfb5309756181681de4f5a1822d80" },
      { path: "config.json", size: 2993, sha256: "b028de63b0ed8b37107acaaf1475d40d6d4feb5721153674e7d1d0bdbfd0f258" },
      { path: "generation_config.json", size: 248, sha256: "dc0cbe66543f310896469b7b1448af792f403293a1080baaf04d586c57b23e48" },
      { path: "onnx/decoder_model_merged_q4.onnx", size: 885982, sha256: "33f9c1311878df2140e7286f76d9e3acb29d77d91f724210674b0b63d8330df5" },
      { path: "onnx/decoder_model_merged_q4.onnx_data", size: 1209126912, sha256: "c6f4807e1287961a354b0bc6f8d4c68c658f707a9541e771a297dfefaf4a1e14" },
      { path: "onnx/embed_tokens_q4.onnx", size: 857, sha256: "0255dd844858758f452d9678f1e2c91db178f21b7da254d29b12e7fe3d23e305" },
      { path: "onnx/embed_tokens_q4.onnx_data", size: 325795840, sha256: "9a6404d9b1c79ffc038d5c28deec04d419efb4594125453c991be38b4522ecb6" },
      { path: "onnx/vision_encoder_fp16.onnx", size: 345412, sha256: "f238547d217c291f15adddd2532b195456fc6ec955b9c4420dce9f1d4590549d" },
      { path: "onnx/vision_encoder_fp16.onnx_data", size: 667748352, sha256: "ce9c4352f07aedb7daebdfdb9a723fa2ca3017b56e609a512f65318ceb052563" },
      { path: "preprocessor_config.json", size: 336, sha256: "6a970fd06f30e6943b3e2c14d5d3b42d49b06cf99b99103d56689bef462d90f8" },
      { path: "processor_config.json", size: 1300, sha256: "14932921ca485d458a04dafd8069fbb0a4505622a48208d19ed247115801385b" },
      { path: "tokenizer.json", size: 19226111, sha256: "89da80cc6689bef4d90cc1028249436975ffb0814618f1d93c65310e05801a9b" },
      { path: "tokenizer_config.json", size: 10069, sha256: "5dcac2c1306b11d1e18ec4c024a174bded2ca3178ce87b0aa590711696407f3d" },
    ],
  },
];

export function nativeModelManifest(id: string): NativeModelManifest | undefined {
  return NATIVE_MODEL_MANIFESTS.find((manifest) => manifest.id === id);
}

/** Bytes a first download of this model fetches (every listed file). */
export function nativeModelDownloadBytes(id: string): number {
  return nativeModelManifest(id)?.files.reduce((total, file) => total + file.size, 0) ?? 0;
}
