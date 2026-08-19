/**
 * TTS Service - Text-to-Speech using Sarvam AI Bulbul v3
 * Handles TTS for Indian languages supported by Sarvam
 */

import { SarvamAIClient } from 'sarvamai';

/**
 * Languages supported by Sarvam Bulbul v3 TTS
 * Maps application language codes to Sarvam BCP-47 codes
 * 
 * NOTE: Sarvam TTS currently supports only these 11 Indian languages.
 * Urdu and Assamese are NOT supported by Bulbul v3 TTS (only STT).
 */
const SARVAM_TTS_LANGUAGES = {
  'en': 'en-IN',    // English (Indian accent)
  'hi': 'hi-IN',    // Hindi
  'bn': 'bn-IN',    // Bengali
  'ta': 'ta-IN',    // Tamil
  'te': 'te-IN',    // Telugu
  'kn': 'kn-IN',    // Kannada
  'ml': 'ml-IN',    // Malayalam
  'mr': 'mr-IN',    // Marathi
  'gu': 'gu-IN',    // Gujarati
  'pa': 'pa-IN',    // Punjabi
  'or': 'od-IN',    // Odia (app code or → Sarvam od-IN)
  'od': 'od-IN'     // Legacy alias
  // 'ur' and 'as' are NOT supported by Sarvam TTS - will fallback to browser TTS
};

/**
 * Check if language is supported by Sarvam TTS
 */
export function isSarvamTTSSupported(langCode) {
  return langCode in SARVAM_TTS_LANGUAGES;
}

/**
 * Get Sarvam language code from application language code
 */
function getSarvamLanguageCode(appLangCode) {
  return SARVAM_TTS_LANGUAGES[appLangCode] || null;
}

/**
 * Generate speech from text using Sarvam Bulbul v3
 * 
 * @param {string} text - Text to convert to speech
 * @param {string} targetLang - Target language code (e.g., 'hi', 'ta')
 * @param {string} apiKey - Sarvam API key
 * @returns {Promise<Buffer>} Audio data as buffer
 */
export async function generateSpeech(text, targetLang, apiKey) {
  try {
    // Check if language is supported
    const sarvamLangCode = getSarvamLanguageCode(targetLang);
    
    if (!sarvamLangCode) {
      throw new Error(`Language ${targetLang} not supported by Sarvam TTS`);
    }

    // Initialize Sarvam client
    const client = new SarvamAIClient({ apiKey: apiKey });

    // Generate speech using CORRECT API method: convert (not generate)
    // API parameters for bulbul:v3:
    // - language_code (NOT target_language_code)
    // - text
    // - model: 'bulbul:v3'
    // - speaker (optional, default voice used if omitted)
    // - pace (optional, 0.5-2.0 for v3)
    // - enable_preprocessing (optional)
    // - sample_rate (optional)
    const response = await client.textToSpeech.convert({
      text: text,
      language_code: sarvamLangCode,  // Correct parameter name
      model: 'bulbul:v3',
      speaker: 'meera',  // Default female voice
      pace: 1.0,
      enable_preprocessing: true
    });

    // Response contains base64-encoded audio
    // Decode it to buffer
    if (response.audios && response.audios.length > 0) {
      const audioBase64 = response.audios[0];
      return Buffer.from(audioBase64, 'base64');
    } else {
      throw new Error('No audio data returned from Sarvam TTS');
    }

  } catch (error) {
    console.error('❌ Sarvam TTS error:', error.message);
    throw error;
  }
}

/**
 * Get list of supported TTS languages
 */
export function getSupportedLanguages() {
  return Object.keys(SARVAM_TTS_LANGUAGES);
}

export default {
  isSarvamTTSSupported,
  generateSpeech,
  getSupportedLanguages
};
