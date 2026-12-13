// src/elevenlabs.js
// Shared ElevenLabs SDK client. The SDK reads ELEVENLABS_API_KEY from the
// environment, which src/index.js loads from .env via dotenv at startup.
require('dotenv').config();
const { ElevenLabsClient } = require('@elevenlabs/elevenlabs-js');

const elevenlabs = new ElevenLabsClient();

module.exports = { elevenlabs };
