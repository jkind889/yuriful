# Slice 11 · Readable images

Find a picture from what it shows or from a similar reference. Follow [rules 11–13, 22, 29–30, 76 and D5](agent-canvas-spec.md).

- Each referenced image in a folder can have a readable Markdown companion beside the original. Record the known source and dominant colours. Keep the owner's description separate from the agent's. Preserve originals, board files and Undo.
- A standing request lets connected agents take a small batch of undescribed images, fill the agent field, and leave unfinished images available again. Support a nightly pass with an existing agent. Yuriful stores no provider key.
- Board search and agent reads use the descriptions. If there are none, name the file and say so.
- Select a picture, choose Image details and Find similar. Show nearby matches across boards, with links to the items. Compute likeness locally. Measure CPU speed and retrieval on repeatable inputs, exercise restart, missing weights and interrupted writes, then review the whole slice.

## CPU check

The local model is [Xenova's quantized DINOv2 Small](https://huggingface.co/Xenova/dinov2-small), pinned by revision and SHA-256. ONNX Runtime takes an RGB centre crop and returns one 384-number vector for the picture. Compare unit vectors by dot product. A cache entry takes 1,536 bytes before filesystem overhead.

Run `npm run model:install` once, then `npm run model:bench` offline. On an Intel Core Ultra 7 270K Plus, startup took 263 ms. Indexing 24 synthetic pictures took 694 ms, reading the cache 15 ms. Of 12 translated, resized JPEG designs, 10 ranked their original first among 12 candidates with the same palette.

A separate check used [scikit-image sample images](https://scikit-image.org/docs/stable/api/skimage.data.html) including portraits, textures and objects. All 12 JPEG crops ranked their own original first. Startup took 290 ms, indexing 24 pictures 757 ms, reading the cache 15 ms. These checks measure repeat images. They do not measure whether unrelated pictures feel right together.
