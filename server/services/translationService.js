/**
 * Translation Service - Abstraction layer for translation providers
 * Currently uses MyMemory Translation API
 */

import fetch from 'node-fetch';

/**
 * Language mapping - Maps application language codes to translation API codes
 * Most codes are identical, but this allows for future customization
 */
const LANGUAGE_MAP = {
  'en': 'en',
  'ta': 'ta',
  'hi': 'hi',
  'te': 'te',
  'kn': 'kn',
  'ml': 'ml',
  'bn': 'bn',
  'mr': 'mr',
  'gu': 'gu',
  'pa': 'pa',
  'ur': 'ur',
  'or': 'or',
  'as': 'as'
};

/**
 * Get the translation API language code
 */
function getApiLanguageCode(appLangCode) {
  return LANGUAGE_MAP[appLangCode] || appLangCode;
}

/**
 * Translate text using MyMemory Translation API
 * 
 * @param {string} text - Text to translate
 * @param {string} sourceLang - Source language code (e.g., 'en', 'ta')
 * @param {string} targetLang - Target language code (e.g., 'es', 'fr')
 * @param {string} email - Optional email for higher rate limit (10K words/day vs 1K)
 * @returns {Promise<string>} Translated text
 */
export async function translateText(text, sourceLang, targetLang, email = null) {
  try {
    // Skip translation if source and target are the same
    if (sourceLang === targetLang) {
      return text;
    }

    // Map application language codes to API codes
    const apiSourceLang = getApiLanguageCode(sourceLang);
    const apiTargetLang = getApiLanguageCode(targetLang);

    // Build MyMemory API URL
    const baseUrl = 'https://api.mymemory.translated.net/get';
    const params = new URLSearchParams({
      q: text,
      langpair: `${apiSourceLang}|${apiTargetLang}`
    });

    // Add email parameter for higher rate limit if provided
    if (email) {
      params.append('de', email);
    }

    const url = `${baseUrl}?${params.toString()}`;

    // Make API request
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      throw new Error(`MyMemory API returned status ${response.status}`);
    }

    const data = await response.json();

    // Check for errors in response
    if (data.responseStatus !== 200 && data.responseStatus !== '200') {
      throw new Error(`Translation failed: ${data.responseDetails || 'Unknown error'}`);
    }

    // Extract translated text
    const translatedText = data.responseData?.translatedText;

    if (!translatedText) {
      throw new Error('No translation returned from API');
    }

    return translatedText;

  } catch (error) {
    console.error('❌ Translation error:', error.message);
    // In case of translation failure, return original text
    // This prevents the entire system from failing due to translation issues
    return text;
  }
}

/**
 * Get language name for display
 */
export function getLanguageName(langCode) {
  const languageNames = {
    'en': 'English',
    'ta': 'Tamil',
    'hi': 'Hindi',
    'te': 'Telugu',
    'kn': 'Kannada',
    'ml': 'Malayalam',
    'bn': 'Bengali',
    'mr': 'Marathi',
    'gu': 'Gujarati',
    'pa': 'Punjabi',
    'ur': 'Urdu',
    'or': 'Odia',
    'od': 'Odia',
    'as': 'Assamese'
  };
  
  return languageNames[langCode] || langCode;
}

export default {
  translateText,
  getLanguageName
};
