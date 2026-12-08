// Starter questions. Three sets:
//   TEST_SEED     the test task (known answers). Plain English and counting only, so anyone who
//                 opens the link (a judge in any country too) can pass by paying attention.
//   HIDDEN_SEED   hidden checks (known answers), mixed into the normal list.
//   PLATFORM_SEED our own paid tasks. No known answer: checked by agreement (workers: 3) or simply
//                 accepted when valid (workers: 1).
//
// Rules for every item:
//   - answered with a tap: yes/no, one option, or a number. Never typed text.
//   - TEST and HIDDEN items are easy checks with one clear answer (counting and plain sense are fine there).
//   - PLATFORM items (what an AI pays for) must be things an AI cannot reliably do alone: a native
//     speaker's ear, local culture, what is true where the person is right now, a human sign-off before
//     an AI acts, or human taste. If another AI could answer it, it is not a platform task
//     (docs/plan-reconcept.md section 3). Items that broke this rule are in RETIRED_PLATFORM_KEYS.
//   - test and hidden items have ONE answer nobody could argue with. "Natural or not" items there
//     are either an ordinary sentence or the same words in scrambled order, never a borderline case.
//   - respectful: no politics, religion, caste, insults or personal data.
//   - hidden checks and platform tasks use the same question wordings, so they look alike.
//
// `key` never changes once used: the task id is made from it, which is what makes seeding repeatable.
import type { AnswerType, AnswerValue, LanguageCode } from '../contract.ts';

export interface SeedItem {
  key: string;
  question: string;
  context?: string;
  type: AnswerType;
  options?: string[];
  /** The right answer. Required for test and hidden items, absent for platform tasks. */
  answer?: AnswerValue;
  /** Platform tasks only: 3 = paid when most of 3 workers agree. Default 1. */
  workers?: 1 | 3;
  /** Only speakers of this language see it. Set by languageOf() below, not by hand. */
  language?: LanguageCode;
}

// The same wordings are reused on purpose (see the last rule above).
const Q = {
  english: 'Does this sentence sound like natural English?',
  hinglish: 'Does this Hinglish message sound natural, the way people really text?',
  hindi: 'Does this Hindi sentence sound natural?',
  same: 'Are these two lines exactly the same?',
  polite: 'Is this reply polite?',
  mostPolite: 'Which reply is the most polite?',
  oddOne: 'Which word does not belong with the others?',
  feeling: 'How does this message feel?',
} as const;
const FEELINGS = ['Happy', 'Neutral', 'Upset'];
const lines = (a: string, b: string) => `Line 1: ${a}\nLine 2: ${b}`;

export const TEST_SEED: SeedItem[] = [
  { key: 'test-01', type: 'yes_no', question: Q.english, context: 'I am going to the market to buy some vegetables.', answer: true },
  { key: 'test-02', type: 'yes_no', question: Q.english, context: 'Market the to going vegetables I buy am some.', answer: false },
  { key: 'test-03', type: 'number', question: 'How many apples are in this line?', context: '🍎 🍌 🍎 🍊 🍎 🍎', answer: 4 },
  { key: 'test-04', type: 'choice', question: 'Which one of these is a fruit?', options: ['Chair', 'Banana', 'Bus', 'Shirt'], answer: 1 },
  { key: 'test-05', type: 'number', question: 'How many times does the word "chai" appear in this line?', context: 'chai, coffee, chai, lassi, water, chai', answer: 3 },
  { key: 'test-06', type: 'yes_no', question: 'A shop sign says "Open 9 am to 9 pm". It is 10 pm now. Is the shop open?', answer: false },
  { key: 'test-07', type: 'choice', question: Q.oddOne, options: ['Apple', 'Mango', 'Banana', 'Bicycle'], answer: 3 },
  { key: 'test-08', type: 'number', question: 'One cup of tea costs 10 rupees. How many rupees do 3 cups cost?', answer: 30 },
  { key: 'test-09', type: 'yes_no', question: Q.polite, context: 'Thank you so much for your help. Have a nice day!', answer: true },
  { key: 'test-10', type: 'choice', question: 'It is raining heavily. Which of these is the most useful to carry outside?', options: ['Umbrella', 'Sunglasses', 'Pillow', 'Frying pan'], answer: 0 },
  { key: 'test-11', type: 'number', question: 'How many stars are in this line?', context: '⭐ 🌙 ⭐ ⭐ 🌙 ⭐ ⭐', answer: 5 },
  { key: 'test-12', type: 'yes_no', question: Q.same, context: lines('Platform 4, Coach B2, Seat 17', 'Platform 4, Coach B2, Seat 71'), answer: false },
];

export const HIDDEN_SEED: SeedItem[] = [
  // English: an ordinary sentence, or the same kind of words in scrambled order.
  { key: 'hidden-01', type: 'yes_no', question: Q.english, context: 'Please switch off the lights before you leave the room.', answer: true },
  { key: 'hidden-02', type: 'yes_no', question: Q.english, context: 'Lights the before room switch you off leave please the.', answer: false },
  { key: 'hidden-03', type: 'yes_no', question: Q.english, context: 'My sister is coming home for the festival next week.', answer: true },
  { key: 'hidden-04', type: 'yes_no', question: Q.english, context: 'Week next festival the home for coming is sister my.', answer: false },
  // Counting.
  { key: 'hidden-05', type: 'number', question: 'How many bananas are in this line?', context: '🍌 🍎 🍌 🍌 🍊 🍎 🍌 🍌', answer: 5 },
  { key: 'hidden-06', type: 'number', question: 'How many cars are in this line?', context: '🚗 🚌 🚗 🚲 🚗 🚌', answer: 3 },
  { key: 'hidden-07', type: 'number', question: 'How many times does the word "rice" appear in this line?', context: 'rice, dal, roti, rice, sabzi, rice, rice', answer: 4 },
  { key: 'hidden-08', type: 'number', question: 'How many balloons are in this line?', context: '🎈 🎈 ⭐ 🎈 ⭐ 🎈 🎈 🎈', answer: 6 },
  { key: 'hidden-09', type: 'number', question: 'A bus ticket costs 15 rupees. How many rupees do 2 tickets cost?', answer: 30 },
  // Everyday common sense.
  { key: 'hidden-10', type: 'choice', question: Q.oddOne, options: ['Monday', 'Tuesday', 'Mango', 'Friday'], answer: 2 },
  { key: 'hidden-11', type: 'choice', question: 'Which of these do people usually wear on their feet?', options: ['Cap', 'Gloves', 'Shoes', 'Scarf'], answer: 2 },
  { key: 'hidden-12', type: 'choice', question: 'The power has gone out at night. Which of these helps you see?', options: ['Torch', 'Spoon', 'Comb', 'Bucket'], answer: 0 },
  { key: 'hidden-13', type: 'choice', question: 'Which of these is the largest number?', options: ['48', '84', '18', '40'], answer: 1 },
  { key: 'hidden-14', type: 'yes_no', question: 'A train left on time at 6:30 pm. You reached the station at 7:00 pm. Did you miss that train?', answer: true },
  // Careful reading.
  { key: 'hidden-15', type: 'yes_no', question: Q.same, context: lines('Order 58213, 2 kg rice, 1 litre milk', 'Order 58213, 2 kg rice, 1 litre milk'), answer: true },
  { key: 'hidden-16', type: 'yes_no', question: Q.same, context: lines('Ravi Kumar, Flat 302, Lake Road', 'Ravi Kumar, Flat 320, Lake Road'), answer: false },
  // Tone.
  { key: 'hidden-17', type: 'yes_no', question: Q.polite, context: 'Sorry for the delay. I will send it to you within an hour.', answer: true },
  {
    key: 'hidden-18',
    type: 'choice',
    question: Q.mostPolite,
    options: ['That is not my problem.', 'Sure, I am happy to help. Please give me a minute.', 'Why are you asking me?', 'Do it yourself.'],
    answer: 1,
  },
  // Hinglish and Hindi.
  { key: 'hidden-19', type: 'yes_no', question: Q.hinglish, context: 'Kal main office nahi aa paunga, tabiyat theek nahi hai.', answer: true },
  { key: 'hidden-20', type: 'yes_no', question: Q.hinglish, context: 'Paunga nahi kal aa office main, hai nahi theek tabiyat.', answer: false },
  {
    key: 'hidden-21',
    type: 'choice',
    question: 'Someone texts: "Bhai, 5 minute mein pahunch raha hoon." What do they mean?',
    options: ['They will arrive in about 5 minutes', 'They left 5 minutes ago', 'They need 5 rupees', 'They are not coming'],
    answer: 0,
  },
  { key: 'hidden-22', type: 'yes_no', question: Q.hindi, context: 'मुझे आज बाज़ार से सब्ज़ी लानी है।', answer: true },
  { key: 'hidden-23', type: 'yes_no', question: Q.hindi, context: 'लानी बाज़ार है सब्ज़ी से मुझे आज।', answer: false },
  {
    key: 'hidden-24',
    type: 'choice',
    question: 'Someone says: "Chai thandi ho gayi hai." What happened to the tea?',
    options: ['It became cold', 'It became too sweet', 'It spilled', 'It is finished'],
    answer: 0,
  },
  { key: 'hidden-25', type: 'number', question: 'Ek samosa 12 rupaye ka hai. 3 samose kitne rupaye ke honge?', answer: 36 },
  {
    key: 'hidden-26',
    type: 'choice',
    question: 'Which Hinglish reply is the most polite?',
    options: ['Ji zaroor, main abhi bhej deta hoon.', 'Mujhe nahi pata, khud dekh lo.', 'Baar baar mat poochho.', 'Mere paas time nahi hai.'],
    answer: 0,
  },
];

export const PLATFORM_SEED: SeedItem[] = [
  // ---- checked by agreement (3 workers): judgement calls where people are the measure ----
  { key: 'platform-01', workers: 3, type: 'yes_no', question: Q.hinglish, context: 'Mere phone ki battery khatam hone wali hai, baad mein call karta hoon.' },
  { key: 'platform-02', workers: 3, type: 'yes_no', question: Q.hinglish, context: 'Aaj traffic bahut zyada tha, isliye late ho gaya.' },
  { key: 'platform-03', workers: 3, type: 'yes_no', question: Q.hinglish, context: 'Main kal ko market jaa raha tha jab tum call karoge.' },
  { key: 'platform-04', workers: 3, type: 'yes_no', question: Q.hinglish, context: 'Kya aap mujhe apna address WhatsApp kar sakte ho?' },
  { key: 'platform-05', workers: 3, type: 'yes_no', question: Q.hindi, context: 'आपका ऑर्डर कल शाम तक पहुँच जाएगा।' },
  { key: 'platform-06', workers: 3, type: 'yes_no', question: Q.hindi, context: 'कृपया अपना पासवर्ड किसी के साथ साझा न करें।' },
  { key: 'platform-07', workers: 3, type: 'yes_no', question: Q.hindi, context: 'मैं तुम्हें कल फोन करूँगा जब मैं पहुँचा था।' },
  { key: 'platform-08', workers: 3, type: 'yes_no', question: Q.english, context: 'Kindly do the needful and revert back at the earliest.' },
  { key: 'platform-09', workers: 3, type: 'yes_no', question: Q.english, context: 'I will reach there in ten minutes, please wait for me.' },
  { key: 'platform-10', workers: 3, type: 'choice', question: Q.feeling, context: 'Mera order abhi tak nahi aaya. Teen din ho gaye hain.', options: FEELINGS },
  { key: 'platform-11', workers: 3, type: 'choice', question: Q.feeling, context: 'Delivery bahut jaldi ho gayi, thank you!', options: FEELINGS },
  {
    key: 'platform-12',
    workers: 3,
    type: 'choice',
    question: 'Which Hindi line for "Please wait a moment" sounds the most natural when spoken?',
    options: ['कृपया एक क्षण प्रतीक्षा करें।', 'ज़रा एक मिनट रुकिए।', 'एक पल इंतज़ार कीजिए कृपया आप।'],
  },
  {
    key: 'platform-13',
    workers: 3,
    type: 'choice',
    question: 'You are asking a shopkeeper you do not know for a price. Which line sounds the most suitable?',
    options: ['Bhaiya, yeh kitne ka hai?', 'Iska rate batao.', 'Rate?'],
  },
  { key: 'platform-14', workers: 3, type: 'yes_no', question: 'Would most people in India understand this message?', context: 'Net slow chal raha hai, thodi der mein try karo.' },

  // ---- one worker each ----
  { key: 'platform-15', type: 'yes_no', question: Q.english, context: 'The meeting has been preponed to Monday.' },
  { key: 'platform-16', type: 'yes_no', question: Q.english, context: 'Could you please share the report by this evening?' },
  { key: 'platform-17', type: 'yes_no', question: Q.english, context: 'He told me that he will come yesterday.' },
  { key: 'platform-18', type: 'yes_no', question: Q.hinglish, context: 'Bhai, kal ka plan cancel, sab log busy hain.' },
  { key: 'platform-19', type: 'yes_no', question: Q.hinglish, context: 'Mujhe lagta hai ki yeh wala colour zyada accha lagega.' },
  { key: 'platform-20', type: 'yes_no', question: Q.hindi, context: 'बारिश की वजह से आज मैच रद्द हो गया।' },
  { key: 'platform-21', type: 'yes_no', question: Q.hindi, context: 'यह दुकान रविवार को बंद रहती है।' },
  {
    key: 'platform-31',
    type: 'choice',
    question: 'Someone texts: "Thoda late ho jaunga." What do they mean?',
    options: ['I will be a little late', 'I will come early', 'I am not coming', 'I am already there'],
  },
  {
    key: 'platform-32',
    type: 'choice',
    question: 'A friend texts: "Paise bhej diye, check kar lo." What are they asking you to do?',
    options: ['Check that the money has arrived', 'Send money to them', 'Delete the message', 'Call them tomorrow'],
  },
  { key: 'platform-33', type: 'choice', question: Q.mostPolite, options: ['Okay, noted. Thank you for telling me.', 'Whatever.', 'I do not care.', 'Stop messaging me.'] },
  { key: 'platform-34', type: 'yes_no', question: Q.polite, context: 'Aap thoda wait kijiye, main abhi dekh kar batata hoon.' },
  { key: 'platform-35', type: 'yes_no', question: Q.polite, context: 'I already told you once. Read the message again.' },
  { key: 'platform-39', type: 'choice', question: Q.feeling, context: 'Great work on the presentation today!', options: FEELINGS },
  { key: 'platform-41', type: 'yes_no', question: 'Does this look like a normal delivery update?', context: 'Aapka parcel aaj shaam 6 baje tak deliver ho jayega.' },

  // ---- added 8 Dec 2026: what an AI cannot do alone ----
  // Eyes on the real world: true where the person is, right now.
  { key: 'platform-43', type: 'yes_no', question: 'Look outside: is it raining where you are right now?' },
  { key: 'platform-44', type: 'number', question: 'In your area today, what does 1 litre of milk cost, in rupees?' },
  { key: 'platform-45', type: 'yes_no', question: 'In your area, are most small shops open on Sunday?' },
  // Native speaker: AI judges are least reliable in these languages.
  { key: 'platform-46', workers: 3, type: 'yes_no', question: 'Does this Tamil sentence sound natural?', context: 'நான் நாளை காலை கடைக்கு போகிறேன்.' },
  { key: 'platform-47', workers: 3, type: 'yes_no', question: 'Does this Marathi sentence sound natural?', context: 'मी उद्या सकाळी बाजारात जाणार आहे.' },
  { key: 'platform-48', workers: 3, type: 'yes_no', question: 'Does this Bengali sentence sound natural?', context: 'আমি কাল সকালে বাজারে যাব।' },
  // Local culture.
  { key: 'platform-49', workers: 3, type: 'yes_no', question: 'Would this ad line put off people where you live?', context: 'Diwali sale: buy 1, get 1 free on all sweets!' },
  { key: 'platform-50', workers: 3, type: 'yes_no', question: 'Is a box of sweets a good gift when you visit a family for the first time?' },
  // A human sign-off before an AI acts.
  {
    key: 'platform-51',
    workers: 3,
    type: 'yes_no',
    question: 'An AI support agent wants to send this reply to an upset customer. Is it OK to send as it is?',
    context: 'Sorry your order is late. A refund of ₹250 is on its way to you today.',
  },
  {
    key: 'platform-52',
    workers: 3,
    type: 'yes_no',
    question: 'An AI support agent wants to send this reply to an upset customer. Is it OK to send as it is?',
    context: 'As per policy, nothing can be done. Please read the terms.',
  },
  // Human taste: a fact about people, not something another AI can judge.
  {
    key: 'platform-53',
    workers: 3,
    type: 'choice',
    question: 'Which name would make you trust a new home-food delivery service more?',
    options: ['Ghar Ka Khana', 'FoodCorp Solutions', 'Tiffin X99'],
  },
  {
    key: 'platform-54',
    workers: 3,
    type: 'choice',
    question: 'Which message would you be more likely to open?',
    options: ['Your order is on its way 🚚', 'ORDER UPDATE: STATUS CHANGED'],
  },
];

/** Platform items removed because an AI could do them itself (counting, sums, spelling). Their open tasks are cancelled. */
export const RETIRED_PLATFORM_KEYS: string[] = ['platform-22', 'platform-23', 'platform-24', 'platform-25', 'platform-26', 'platform-27', 'platform-28', 'platform-29', 'platform-30', 'platform-36', 'platform-37', 'platform-38', 'platform-40', 'platform-42'];

/**
 * Which language an item needs, worked out from its wording so no item can be forgotten: Hindi or Hinglish
 * questions, and anything written in Tamil, Bengali or Marathi script. English needs no tag: the whole site is
 * in English. Marathi and Hindi share a script, so Marathi is named in its question.
 */
export function languageOf(item: SeedItem): LanguageCode | undefined {
  const text = [item.question, item.context ?? '', ...(item.options ?? [])].join('\n');
  if (/Marathi/.test(item.question)) return 'mr';
  if (/[஀-௿]/.test(text) || /Tamil/.test(item.question)) return 'ta';
  if (/[ঀ-৿]/.test(text) || /Bengali/.test(item.question)) return 'bn';
  if (/[ऀ-ॿ]/.test(text) || /Hindi|Hinglish/.test(item.question)) return 'hi';
  // Hindi written in English letters (Hinglish): a few everyday words no English sentence uses.
  if (HINGLISH_WORDS.test(text)) return 'hi';
  return undefined;
}

const HINGLISH_WORDS = /\b(hai|hain|nahi|kya|kal|aaj|main|mujhe|bhai|kitne|kitna|rupaye|samose?|thoda|jaunga|bhej|diye|kar lo|ho gayi|raha|rahi|chai thandi|paise|abhi|yeh|wala|accha|kijiye|batata)\b/i;
