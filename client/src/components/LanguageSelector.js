import React, { useState } from 'react';
import './LanguageSelector.css';

const SUPPORTED_LANGUAGES = [
  { code: 'en', name: 'English', flag: '🇮🇳' },
  { code: 'ta', name: 'Tamil', flag: '🇮🇳' },
  { code: 'hi', name: 'Hindi', flag: '🇮🇳' },
  { code: 'te', name: 'Telugu', flag: '🇮🇳' },
  { code: 'kn', name: 'Kannada', flag: '🇮🇳' },
  { code: 'ml', name: 'Malayalam', flag: '🇮🇳' },
  { code: 'bn', name: 'Bengali', flag: '🇮🇳' },
  { code: 'mr', name: 'Marathi', flag: '🇮🇳' },
  { code: 'gu', name: 'Gujarati', flag: '🇮🇳' },
  { code: 'pa', name: 'Punjabi', flag: '🇮🇳' },
  { code: 'ur', name: 'Urdu', flag: '🇮🇳' },
  { code: 'or', name: 'Odia', flag: '🇮🇳' },
  { code: 'as', name: 'Assamese', flag: '🇮🇳' }
];

function LanguageSelector({ selectedLanguage, onLanguageChange, showLabel = true, label }) {
  const [isOpen, setIsOpen] = useState(false);

  const handleSelect = (langCode) => {
    onLanguageChange(langCode);
    setIsOpen(false);
  };

  const selectedLang = SUPPORTED_LANGUAGES.find(l => l.code === selectedLanguage) || SUPPORTED_LANGUAGES[0];

  return (
    <div className="language-selector">
      {showLabel && <label className="language-label">{label || '🌐 Translation Language:'}</label>}
      <div className="language-dropdown">
        <button 
          className="language-button"
          onClick={() => setIsOpen(!isOpen)}
          type="button"
        >
          <span className="language-flag">{selectedLang.flag}</span>
          <span className="language-name">{selectedLang.name}</span>
          <span className="dropdown-arrow">{isOpen ? '▲' : '▼'}</span>
        </button>
        
        {isOpen && (
          <div className="language-menu">
            {SUPPORTED_LANGUAGES.map(lang => (
              <button
                key={lang.code}
                className={`language-option ${lang.code === selectedLanguage ? 'selected' : ''}`}
                onClick={() => handleSelect(lang.code)}
                type="button"
              >
                <span className="language-flag">{lang.flag}</span>
                <span className="language-name">{lang.name}</span>
                {lang.code === selectedLanguage && <span className="check-mark">✓</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default LanguageSelector;
export { SUPPORTED_LANGUAGES };
