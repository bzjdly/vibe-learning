# Vibe Learning · DeepSeek Bridge

This DSH plugin connects the local Vibe Learning app to the DeepSeek model already configured in DSH. It also lets any DSH conversation open a new visual learning topic in Vibe Learning.

## Start learning from a conversation

Say something like `我想学傅里叶变换` or `用 Vibe Learning 学 Rust 所有权`. In a DSH conversation with this plugin enabled, the model can call the `vibe_learning_start` tool to:

1. reuse a running Vibe Learning server, or start the local app in the background;
2. create a topic through the app's local `POST /api/new` endpoint;
3. open the topic in the default browser and answer the first question with the DSH bridge.

The same capability is available as the `vibe-learning` runtime skill. Ordinary knowledge questions do not trigger it, and a new topic is not created for follow-up questions inside an existing learning page.

### Conversation context

When the tool creates a topic from a DSH conversation, it also imports the visible dialogue from that same conversation:

- Real user messages and the assistant's final text are included, up to the latest 32,000 characters. If the conversation is longer, the oldest parts are omitted and the tool reports `conversationTruncated: true`.
- Short `⏵` progress lines, reasoning, tool calls, tool results, injected skill catalogs, runtime reminders and other hidden/session-only material are not imported. Images are not copied, and other conversations are not read.
- The text is attached to the new topic's `importedConversation`, shown to the Vibe Learning tutor as study material for later questions, and used when preparing the topic brief. It is stored locally with the topic under `~/.vibe-learning`.
- `POST /<slug>/api/context` with `{ "context": <conversation> }` attaches the same kind of context to an existing topic. It only stores the context; it does not regenerate the brief or rewrite existing Q&A. From then on the tutor prompt contains both the imported dialogue and the page's recent questions and answers.

Requirements: DSH is running with this plugin enabled, and Node.js is available (or DSH's Electron runtime is used). The app is expected in this plugin's parent directory by default; override the port with `VIBE_LEARNING_PORT` if needed.

## DeepSeek bridge

- Listens only on DSH's localhost web server, at `POST /vibe-learning/dsh/stream`.
- Requires a random bearer token stored in `~/.vibe-learning/dsh-bridge.json`.
- Streams newline-delimited JSON events (`delta`, `status`, `done`, `error`) back to the app.
- Uses DSH's `llm.stream`; it does not need a separate DeepSeek API key.
- This is a plain model conversation and does not provide agent tools such as web search or file editing.

The Vibe Learning app reads the bridge address and token from the same file. Set
`VIBE_LEARNING_DSH_BRIDGE` to use a different file path.
