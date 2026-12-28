// Fixed synthetic prompts and recorded replies. No runtime API calls.
export const recorded = "2026-12-28";
export const prompt = {
  "en": "Write a friendly one-sentence reminder to [EMAIL]. Friday’s design review moved from 2 PM to 3 PM. Keep the placeholder.",
  "zh": "請用繁體中文寫一句親切的提醒，告知 [EMAIL] 週五的設計審查從下午兩點改到三點。保留佔位符，只輸出提醒本身，不要提供多個版本。",
  "ja": "金曜のデザインレビューが午後2時から午後3時に変更になりました。宛先は [EMAIL] です。「[EMAIL] 様、」で始まる丁寧な案内文を日本語で一文だけ書いてください。"
};
export const providers = [
  {
    "name": "OpenAI",
    "model": "gpt-6-luna",
    "rates": [
      0.1,
      0.5
    ],
    "source": "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "replies": {
      "en": "Hi [EMAIL], just a friendly reminder that Friday’s design review has moved from 2 PM to 3 PM.",
      "zh": "[EMAIL]，提醒您：週五的設計審查已從下午兩點改到三點，請留意時間喔！",
      "ja": "[EMAIL] 様、金曜のデザインレビューは午後2時から午後3時に変更になりましたので、お知らせいたします。"
    }
  },
  {
    "name": "Anthropic",
    "model": "claude-haiku-5-5",
    "rates": [
      0.1,
      0.5
    ],
    "source": "https://platform.claude.com/docs/en/about-claude/pricing",
    "replies": {
      "en": "Hi [EMAIL], just a friendly reminder that Friday's design review has been moved from 2 PM to 3 PM.",
      "zh": "[EMAIL]您好，溫馨提醒您，週五的設計審查時間已從下午兩點調整為下午三點，期待與您見面！",
      "ja": "[EMAIL] 様、金曜日のデザインレビューの開始時刻が午後2時から午後3時に変更となりましたので、ご案内申し上げます。"
    }
  },
  {
    "name": "Google",
    "model": "gemini-3.1-flash-lite",
    "rates": [
      0.25,
      1.5
    ],
    "source": "https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite",
    "replies": {
      "en": "Hi [EMAIL], just a friendly heads-up that our design review this Friday has been moved from 2 PM to 3 PM.",
      "zh": "[EMAIL]，溫馨提醒您，週五的設計審查會議已調整至下午三點舉行，再請留意時間，謝謝！",
      "ja": "[EMAIL] 様、\n\n金曜のデザインレビューですが、開始時刻が午後2時から午後3時に変更となりましたので、念のためご案内申し上げます。"
    }
  },
  {
    "name": "xAI",
    "model": "grok-4.3",
    "rates": [
      1.25,
      2.5
    ],
    "source": "https://docs.x.ai/developers/models/grok-4.3",
    "replies": {
      "en": "Just a friendly reminder, [EMAIL], that Friday’s design review has been moved from 2 PM to 3 PM.",
      "zh": "[EMAIL]，提醒您：週五的設計審查已從下午兩點改到三點，請留意時間調整。",
      "ja": "[EMAIL] 様、金曜のデザインレビューを午後2時から午後3時へ変更いたしましたので、ご案内申し上げます。"
    }
  }
];
