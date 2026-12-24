const { OpenAI } = require('openai');
const { addUsage } = require('../middleware/tokenBudget');
const { logger } = require('../utils/logger');

let client = null;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function getClient() {
  if (!process.env.GROQ_API_KEY) {
    throw httpError(503, 'GROQ_API_KEY is not configured on the server');
  }
  client ??= new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1'
  });
  return client;
}

// One AI call that returns JSON. Every call goes through here, so every call is counted.
async function askForJson({ userId, source, model, system, prompt, name, schema }) {
  let completion;
  try {
    completion = await getClient().chat.completions.create({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ],
      temperature: 0.1,
      max_tokens: 2000,
      response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }
    });
  } catch (err) {
    if (err.status !== 429) throw err;
    logger.warn('groq_rate_limited', { source, error: err.message });
    throw httpError(503, 'The AI service is busy. Please try again in a minute.');
  }

  await addUsage(userId, source, completion.usage?.total_tokens);

  const choice = completion.choices[0];
  if (choice.finish_reason === 'length') {
    throw httpError(502, 'The AI reply was cut off. Try a narrower question.');
  }
  return JSON.parse(choice.message.content);
}

async function streamText({ userId, source, model, system, prompt, onText }) {
  let text = '';
  let tokens = 0;
  let cutOff = false;
  try {
    const stream = await getClient().chat.completions.create({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ],
      temperature: 0.1,
      max_tokens: 2000,
      stream: true,
      stream_options: { include_usage: true }
    });
    for await (const part of stream) {
      const choice = part.choices?.[0];
      tokens = part.usage?.total_tokens ?? part.x_groq?.usage?.total_tokens ?? tokens;
      if (choice?.finish_reason === 'length') cutOff = true;
      if (choice?.delta?.content) {
        text += choice.delta.content;
        onText(text);
      }
    }
  } catch (err) {
    if (err.status !== 429) throw err;
    logger.warn('groq_rate_limited', { source, error: err.message });
    throw httpError(503, 'The AI service is busy. Please try again in a minute.');
  } finally {
    if (!tokens && text) tokens = Math.ceil((system.length + prompt.length + text.length) / 4);
    await addUsage(userId, source, tokens);
  }
  return { text, cutOff };
}

module.exports = { askForJson, streamText };