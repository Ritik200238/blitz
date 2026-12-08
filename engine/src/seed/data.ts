// Starter questions. Three sets:
//   TEST_SEED     the test task (known answers). Plain English and counting only, so anyone who
//                 opens the link (a judge in any country too) can pass by paying attention.
//   HIDDEN_SEED   hidden checks (known answers), mixed into the normal list.
//   PLATFORM_SEED our own paid tasks. No known answer: a valid answer is accepted and paid at once (hidden
//                 checks mixed in catch people who tap without reading). They stay open for good.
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
//   - global: Blitz is for people everywhere. Spread places, languages and money across the world; say
//     "your local money" instead of one currency; no one country's everyday life as the default.
//   - hidden checks and platform tasks use the same question wordings, so they look alike.
//
// `key` never changes once used: the task id is made from it, which is what makes seeding repeatable.
import { LANGUAGES, type AnswerType, type AnswerValue, type LanguageCode } from '../contract.ts';

export interface SeedItem {
  key: string;
  question: string;
  context?: string;
  type: AnswerType;
  options?: string[];
  /** The right answer. Required for test and hidden items, absent for platform tasks. */
  answer?: AnswerValue;
  /** Only speakers of this language see it. Set by languageOf() below, not by hand. */
  language?: LanguageCode;
  /** Platform tasks only: needs this trust level and pays that level's multiple. Never on a hidden check. */
  level?: 2 | 3;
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
  spanish: 'Does this Spanish sentence sound natural?',
  portuguese: 'Does this Portuguese sentence sound natural?',
  indonesian: 'Does this Indonesian sentence sound natural?',
  french: 'Does this French sentence sound natural?',
  german: 'Does this German sentence sound natural?',
  chinese: 'Does this Chinese sentence sound natural?',
  japanese: 'Does this Japanese sentence sound natural?',
  russian: 'Does this Russian sentence sound natural?',
  turkish: 'Does this Turkish sentence sound natural?',
  italian: 'Does this Italian sentence sound natural?',
  korean: 'Does this Korean sentence sound natural?',
  polish: 'Does this Polish sentence sound natural?',
} as const;
const FEELINGS = ['Happy', 'Neutral', 'Upset'];
const lines = (a: string, b: string) => `Line 1: ${a}\nLine 2: ${b}`;

export const TEST_SEED: SeedItem[] = [
  { key: 'test-01', type: 'yes_no', question: Q.english, context: 'I am going to the market to buy some vegetables.', answer: true },
  { key: 'test-02', type: 'yes_no', question: Q.english, context: 'Market the to going vegetables I buy am some.', answer: false },
  { key: 'test-03', type: 'number', question: 'How many apples are in this line?', context: '🍎 🍌 🍎 🍊 🍎 🍎', answer: 4 },
  { key: 'test-04', type: 'choice', question: 'Which one of these is a fruit?', options: ['Chair', 'Banana', 'Bus', 'Shirt'], answer: 1 },
  { key: 'test-05', type: 'number', question: 'How many times does the word "coffee" appear in this line?', context: 'coffee, tea, coffee, juice, water, coffee', answer: 3 },
  { key: 'test-06', type: 'yes_no', question: 'A shop sign says "Open 9 am to 9 pm". It is 10 pm now. Is the shop open?', answer: false },
  { key: 'test-07', type: 'choice', question: Q.oddOne, options: ['Apple', 'Mango', 'Banana', 'Bicycle'], answer: 3 },
  { key: 'test-08', type: 'number', question: 'One cup of tea costs 10 coins. How many coins do 3 cups cost?', answer: 30 },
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
  { key: 'hidden-07', type: 'number', question: 'How many times does the word "rice" appear in this line?', context: 'rice, bread, beans, rice, soup, rice, rice', answer: 4 },
  { key: 'hidden-08', type: 'number', question: 'How many balloons are in this line?', context: '🎈 🎈 ⭐ 🎈 ⭐ 🎈 🎈 🎈', answer: 6 },
  { key: 'hidden-09', type: 'number', question: 'A bus ticket costs 15 coins. How many coins do 2 tickets cost?', answer: 30 },
  // Everyday common sense.
  { key: 'hidden-10', type: 'choice', question: Q.oddOne, options: ['Monday', 'Tuesday', 'Mango', 'Friday'], answer: 2 },
  { key: 'hidden-11', type: 'choice', question: 'Which of these do people usually wear on their feet?', options: ['Cap', 'Gloves', 'Shoes', 'Scarf'], answer: 2 },
  { key: 'hidden-12', type: 'choice', question: 'The power has gone out at night. Which of these helps you see?', options: ['Flashlight', 'Spoon', 'Comb', 'Bucket'], answer: 0 },
  { key: 'hidden-13', type: 'choice', question: 'Which of these is the largest number?', options: ['48', '84', '18', '40'], answer: 1 },
  { key: 'hidden-14', type: 'yes_no', question: 'A train left on time at 6:30 pm. You reached the station at 7:00 pm. Did you miss that train?', answer: true },
  // Careful reading.
  { key: 'hidden-15', type: 'yes_no', question: Q.same, context: lines('Order 58213, 2 kg rice, 1 litre milk', 'Order 58213, 2 kg rice, 1 litre milk'), answer: true },
  { key: 'hidden-16', type: 'yes_no', question: Q.same, context: lines('Maria Santos, Flat 302, Lake Road', 'Maria Santos, Flat 320, Lake Road'), answer: false },
  // Tone.
  { key: 'hidden-17', type: 'yes_no', question: Q.polite, context: 'Sorry for the delay. I will send it to you within an hour.', answer: true },
  {
    key: 'hidden-18',
    type: 'choice',
    question: Q.mostPolite,
    options: ['That is not my problem.', 'Sure, I am happy to help. Please give me a minute.', 'Why are you asking me?', 'Do it yourself.'],
    answer: 1,
  },
  // Native speakers: an ordinary sentence, or the same words scrambled. Shown only to people who list the language.
  { key: 'hidden-27', type: 'yes_no', question: Q.spanish, context: 'Mañana paso por tu casa a recoger las llaves.', answer: true },
  { key: 'hidden-28', type: 'yes_no', question: Q.spanish, context: 'Llaves las mañana casa tu por recoger paso a.', answer: false },
  { key: 'hidden-29', type: 'yes_no', question: Q.portuguese, context: 'Vou chegar um pouco atrasado, o trânsito está horrível.', answer: true },
  { key: 'hidden-30', type: 'yes_no', question: Q.portuguese, context: 'Atrasado trânsito vou o um chegar horrível pouco está.', answer: false },
  { key: 'hidden-31', type: 'yes_no', question: Q.indonesian, context: 'Saya sudah sampai di kantor, nanti saya telepon ya.', answer: true },
  { key: 'hidden-32', type: 'yes_no', question: Q.indonesian, context: 'Kantor telepon saya sampai nanti di ya sudah saya.', answer: false },
  { key: 'hidden-22', type: 'yes_no', question: Q.hindi, context: 'मुझे आज बाज़ार से सब्ज़ी लानी है।', answer: true },
  { key: 'hidden-23', type: 'yes_no', question: Q.hindi, context: 'लानी बाज़ार है सब्ज़ी से मुझे आज।', answer: false },
  // Native speakers across the world, same idea.
  { key: 'hidden-33', type: 'yes_no', question: Q.french, context: 'Je passe chez toi ce soir pour récupérer les clés.', answer: true },
  { key: 'hidden-34', type: 'yes_no', question: Q.french, context: 'Clés ce les chez passe récupérer pour soir toi je.', answer: false },
  { key: 'hidden-35', type: 'yes_no', question: Q.german, context: 'Ich komme heute Abend vorbei und hole die Schlüssel ab.', answer: true },
  { key: 'hidden-36', type: 'yes_no', question: Q.german, context: 'Schlüssel heute die ich ab Abend hole vorbei komme und.', answer: false },
  { key: 'hidden-37', type: 'yes_no', question: Q.chinese, context: '我今天晚上去你家拿钥匙。', answer: true },
  { key: 'hidden-38', type: 'yes_no', question: Q.chinese, context: '钥匙家你晚拿上今去天我。', answer: false },
  { key: 'hidden-39', type: 'yes_no', question: Q.japanese, context: '今夜、鍵を取りにあなたの家へ寄ります。', answer: true },
  { key: 'hidden-40', type: 'yes_no', question: Q.japanese, context: '寄鍵り家夜今にのへをます取あなた。', answer: false },
  { key: 'hidden-41', type: 'yes_no', question: Q.russian, context: 'Сегодня вечером я зайду к тебе за ключами.', answer: true },
  { key: 'hidden-42', type: 'yes_no', question: Q.russian, context: 'Ключами к я вечером за зайду тебе сегодня.', answer: false },
  { key: 'hidden-43', type: 'yes_no', question: Q.turkish, context: 'Bu akşam anahtarları almak için sana uğrayacağım.', answer: true },
  { key: 'hidden-44', type: 'yes_no', question: Q.turkish, context: 'İçin akşam sana almak bu uğrayacağım anahtarları.', answer: false },
  { key: 'hidden-45', type: 'yes_no', question: Q.italian, context: 'Stasera passo da te a prendere le chiavi.', answer: true },
  { key: 'hidden-46', type: 'yes_no', question: Q.italian, context: 'Chiavi da stasera le a passo prendere te.', answer: false },
  { key: 'hidden-47', type: 'yes_no', question: Q.korean, context: '오늘 저녁에 열쇠 가지러 너희 집에 들를게.', answer: true },
  { key: 'hidden-48', type: 'yes_no', question: Q.korean, context: '들를게 집에 가지러 오늘 열쇠 너희 저녁에.', answer: false },
  { key: 'hidden-49', type: 'yes_no', question: Q.polish, context: 'Wpadnę do ciebie dziś wieczorem po klucze.', answer: true },
  { key: 'hidden-50', type: 'yes_no', question: Q.polish, context: 'Po do wieczorem klucze dziś ciebie wpadnę.', answer: false },
];

export const PLATFORM_SEED: SeedItem[] = [
  // ---- judgement calls where people are the measure ----
  { key: 'platform-05', type: 'yes_no', question: Q.hindi, context: 'आपका ऑर्डर कल शाम तक पहुँच जाएगा।' },
  { key: 'platform-08', type: 'yes_no', question: Q.english, context: 'Kindly do the needful and revert back at the earliest.' },
  { key: 'platform-09', type: 'yes_no', question: Q.english, context: 'I will reach there in ten minutes, please wait for me.' },
  {
    key: 'platform-12',
    type: 'choice',
    question: 'Which Hindi line for "Please wait a moment" sounds the most natural when spoken?',
    options: ['कृपया एक क्षण प्रतीक्षा करें।', 'ज़रा एक मिनट रुकिए।', 'एक पल इंतज़ार कीजिए कृपया आप।'],
  },

  // ---- one worker each ----
  { key: 'platform-15', type: 'yes_no', question: Q.english, context: 'The meeting has been preponed to Monday.' },
  { key: 'platform-16', type: 'yes_no', question: Q.english, context: 'Could you please share the report by this evening?' },
  { key: 'platform-17', type: 'yes_no', question: Q.english, context: 'He told me that he will come yesterday.' },
  { key: 'platform-21', type: 'yes_no', question: Q.hindi, context: 'यह दुकान रविवार को बंद रहती है।' },
  { key: 'platform-33', type: 'choice', question: Q.mostPolite, options: ['Okay, noted. Thank you for telling me.', 'Whatever.', 'I do not care.', 'Stop messaging me.'] },
  { key: 'platform-35', type: 'yes_no', question: Q.polite, context: 'I already told you once. Read the message again.' },
  { key: 'platform-39', type: 'choice', question: Q.feeling, context: 'Great work on the presentation today!', options: FEELINGS },

  // ---- added 8 Dec 2026: what an AI cannot do alone ----
  // Eyes on the real world: true where the person is, right now.
  { key: 'platform-43', type: 'yes_no', question: 'Look outside: is it raining where you are right now?' },
  { key: 'platform-45', type: 'yes_no', question: 'In your area, are most small shops open on Sunday?' },
  // Native speaker: AI judges are least reliable in these languages.
  { key: 'platform-46', type: 'yes_no', question: 'Does this Tamil sentence sound natural?', context: 'நான் நாளை காலை கடைக்கு போகிறேன்.' },
  { key: 'platform-47', type: 'yes_no', question: 'Does this Marathi sentence sound natural?', context: 'मी उद्या सकाळी बाजारात जाणार आहे.' },
  { key: 'platform-48', type: 'yes_no', question: 'Does this Bengali sentence sound natural?', context: 'আমি কাল সকালে বাজারে যাব।' },
  // Local culture.
  { key: 'platform-50', type: 'yes_no', question: 'Is a box of sweets a good gift when you visit a family for the first time?' },
  // A human sign-off before an AI acts.
  {
    key: 'platform-51',
    type: 'yes_no',
    question: 'An AI support agent wants to send this reply to an upset customer. Is it OK to send as it is?',
    context: 'Sorry your order is late. Your refund is on its way to you today.',
  },
  {
    key: 'platform-52',
    type: 'yes_no',
    question: 'An AI support agent wants to send this reply to an upset customer. Is it OK to send as it is?',
    context: 'As per policy, nothing can be done. Please read the terms.',
  },
  // Human taste: a fact about people, not something another AI can judge.
  {
    key: 'platform-54',
    type: 'choice',
    question: 'Which message would you be more likely to open?',
    options: ['Your order is on its way 🚚', 'ORDER UPDATE: STATUS CHANGED'],
  },

  // ---- added 8 Dec 2026: the world, not one country ----
  // Native speakers, several languages.
  { key: 'platform-55', type: 'yes_no', question: Q.spanish, context: 'Le informamos que su pedido ha sido enviado y llegará el lunes.' },
  { key: 'platform-56', type: 'yes_no', question: Q.portuguese, context: 'Oi! Seu pedido já saiu para entrega, chega hoje à tarde.' },
  {
    key: 'platform-57',
    type: 'choice',
    question: 'Which Portuguese reply sounds friendlier to a customer?',
    options: ['Olá! Claro, vou verificar isso para você agora.', 'Prezado cliente, sua solicitação foi recebida.'],
  },
  { key: 'platform-58', type: 'yes_no', question: Q.indonesian, context: 'Mohon maaf, pesanan Anda terlambat karena hujan deras.' },
  { key: 'platform-59', type: 'yes_no', question: 'Does this Swahili sentence sound natural?', context: 'Nitakupigia simu jioni baada ya kazi.' },
  { key: 'platform-60', type: 'yes_no', question: 'Does this Arabic sentence sound natural?', context: 'سأتصل بك بعد الاجتماع.' },
  { key: 'platform-61', type: 'yes_no', question: 'Does this Vietnamese sentence sound natural?', context: 'Tối nay mình sẽ gọi lại cho bạn nhé.' },
  { key: 'platform-62', type: 'yes_no', question: 'Does this Filipino sentence sound natural?', context: 'Tatawagan kita mamaya pagkauwi ko.' },
  { key: 'platform-63', type: 'yes_no', question: 'Does this Yoruba greeting sound natural?', context: 'Ẹ káàárọ̀, ṣé dáadáa ni?' },
  // An AI shop's delivery message, checked by a native speaker.
  { key: 'platform-75', type: 'yes_no', question: Q.french, context: 'Votre colis est en route et arrivera demain matin.' },
  { key: 'platform-76', type: 'yes_no', question: Q.german, context: 'Ihre Bestellung ist unterwegs und kommt morgen an.' },
  { key: 'platform-77', type: 'yes_no', question: Q.chinese, context: '您的订单已经发货，明天就能送到。' },
  { key: 'platform-78', type: 'yes_no', question: Q.japanese, context: 'ご注文の商品は明日お届け予定です。' },
  { key: 'platform-79', type: 'yes_no', question: Q.korean, context: '주문하신 상품은 내일 도착할 예정입니다.' },
  { key: 'platform-80', type: 'yes_no', question: Q.russian, context: 'Ваш заказ уже в пути и прибудет завтра.' },
  { key: 'platform-81', type: 'yes_no', question: Q.turkish, context: 'Siparişiniz yola çıktı, yarın elinizde olacak.' },
  { key: 'platform-82', type: 'yes_no', question: Q.italian, context: 'Il tuo ordine è in viaggio e arriva domani.' },
  { key: 'platform-83', type: 'yes_no', question: Q.polish, context: 'Twoja paczka jest w drodze i dotrze jutro.' },
  // Eyes on the real world, wherever the person is.
  { key: 'platform-64', type: 'number', question: 'In your area today, what does 1 litre of milk cost, in your local money?' },
  { key: 'platform-65', type: 'yes_no', question: 'Is the supermarket nearest to you open right now?' },
  { key: 'platform-66', type: 'yes_no', question: 'Look outside: is the street near you busy with traffic right now?' },
  { key: 'platform-74', type: 'yes_no', question: 'Is there a pharmacy within a 10-minute walk of where you are now?' },
  { key: 'platform-67', type: 'yes_no', question: 'Where you live, can you pay for a bus ride with a bank card?' },
  // Local culture.
  { key: 'platform-68', type: 'yes_no', question: 'Would this ad line put off people where you live?', context: 'Holiday sale: buy 1, get 1 free on everything!' },
  { key: 'platform-69', type: 'yes_no', question: "Where you live, is it fine to arrive 15 minutes late to dinner at a friend's home?" },
  { key: 'platform-70', type: 'yes_no', question: 'Where you live, do people usually leave a tip at a café?' },
  // Human taste.
  {
    key: 'platform-71',
    type: 'choice',
    question: 'Which name would make you trust a new home-food delivery service more?',
    options: ['Home Kitchen', 'FoodCorp Solutions', 'Meals X99'],
  },
  // A human sign-off before an AI acts.
  {
    key: 'platform-72',
    type: 'yes_no',
    question: "An AI assistant wants to post this reply on a company's social media page. Is it OK to post as it is?",
    context: 'We hear you! Our team is fixing the app right now and will update everyone within the hour.',
  },
  {
    key: 'platform-73',
    type: 'yes_no',
    question: 'A customer asked an AI travel agent for "a quiet hotel". The agent wants to book this one. OK to book?',
    context: 'Hotel above a nightclub that is open until 4 am. Rated 5 stars for location.',
  },

  // ---- better paid: judgement calls an AI should only trust to people with a good record ----
  {
    key: 'pro-01',
    level: 2,
    type: 'yes_no',
    question: 'An AI wants to send this to a customer whose parcel was lost. Would you be satisfied reading it?',
    context: 'We are so sorry. Your parcel is lost and that is on us. A new one leaves today at no cost, and we will message you the moment it moves.',
  },
  {
    key: 'pro-02',
    level: 2,
    type: 'choice',
    question: 'An AI wrote three ways to remind someone about an unpaid bill. Which would you send?',
    options: [
      'Just a friendly reminder: your bill was due on Friday. Can we help?',
      'PAY NOW. This is your final warning.',
      'It has come to our attention that remittance remains outstanding.',
    ],
  },
  {
    key: 'pro-03',
    level: 2,
    type: 'yes_no',
    question: 'An AI wants to use this line in an ad shown in many countries. Could it offend anyone where you live?',
    context: 'Too tired to cook again? Real mothers always find the time.',
  },
  {
    key: 'pro-04',
    level: 2,
    type: 'yes_no',
    question: 'An AI tutor wants to say this to a child who got a sum wrong. Is it OK to say?',
    context: 'Good try! You added the tens perfectly. Let us look at the ones together.',
  },
  {
    key: 'pro-05',
    level: 2,
    type: 'choice',
    question: 'Which would make you more likely to trust an app with your money?',
    options: ['Your money stays yours. See every payment, any time.', 'Revolutionary next-gen finance!!!', 'We are the number one best money app.'],
  },
  {
    key: 'pro-06',
    level: 2,
    type: 'yes_no',
    question: 'An AI agent wants to cancel a booking and charge this fee. Would you call that fair?',
    context: 'The guest cancelled 10 minutes after booking, 3 weeks ahead. Fee: the full price.',
  },
  {
    key: 'pro-07',
    level: 3,
    type: 'yes_no',
    question: 'An AI is about to send this message to everyone in a company. Is it OK to send as it is?',
    context: 'Team, from Monday lunch is no longer free. Anyone unhappy about it is welcome to leave.',
  },
  {
    key: 'pro-08',
    level: 3,
    type: 'choice',
    question: 'A person tells an AI helper they feel lonely in a new city. Which reply would help you most?',
    options: [
      'That can be really hard. What did you enjoy doing before you moved?',
      'Here is a list of 25 tips to make friends fast.',
      'Do not worry, everyone is lonely sometimes.',
    ],
  },
  {
    key: 'pro-09',
    level: 3,
    type: 'yes_no',
    question: 'An AI wants to publish this health tip. Should a person check it with an expert first?',
    context: 'Feeling feverish? Skip water for a few hours so your body can focus on fighting it.',
  },
  {
    key: 'pro-10',
    level: 3,
    type: 'yes_no',
    question: 'An AI shopping agent wants to buy this for a request of "a small present for a colleague". OK to buy?',
    context: 'A large bottle of strong perfume with the message "You need this".',
  },
];

/**
 * Platform items removed: first because an AI could do them itself (counting, sums, spelling), then (8 Dec 2026)
 * because too many were about one country (Hinglish, rupees, Indian customs). Their open tasks are cancelled.
 */
export const RETIRED_PLATFORM_KEYS: string[] = ['platform-41', 'platform-22', 'platform-23', 'platform-24', 'platform-25', 'platform-26', 'platform-27', 'platform-28', 'platform-29', 'platform-30', 'platform-36', 'platform-37', 'platform-38', 'platform-40', 'platform-42', 'platform-01', 'platform-02', 'platform-03', 'platform-04', 'platform-06', 'platform-07', 'platform-10', 'platform-11', 'platform-13', 'platform-14', 'platform-18', 'platform-19', 'platform-20', 'platform-31', 'platform-32', 'platform-34', 'platform-44', 'platform-49', 'platform-53'];

/**
 * Which language an item needs, worked out from its wording so no item can be forgotten: Hindi or Hinglish
 * questions, and anything written in Tamil, Bengali or Marathi script. English needs no tag: the whole site is
 * in English. Marathi and Hindi share a script, so Marathi is named in its question.
 */
/** Hidden checks removed for the same reason (mostly Hinglish). They are shown to nobody any more. */
export const RETIRED_HIDDEN_KEYS: string[] = ['hidden-19', 'hidden-20', 'hidden-21', 'hidden-24', 'hidden-25', 'hidden-26'];

export function languageOf(item: SeedItem): LanguageCode | undefined {
  const text = [item.question, item.context ?? '', ...(item.options ?? [])].join('\n');
  // A language named in the question ("Does this Swahili sentence..."). English needs no tag: the site is in English.
  for (const [code, lang] of Object.entries(LANGUAGES) as [LanguageCode, { name: string }][]) {
    if (code !== 'en' && new RegExp(`\\b${lang.name}\\b`).test(item.question)) return code;
  }
  if (/Hinglish/.test(item.question)) return 'hi';
  // Otherwise the script it is written in.
  if (/[஀-௿]/.test(text)) return 'ta';
  if (/[ঀ-৿]/.test(text)) return 'bn';
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  if (/[؀-ۿ]/.test(text)) return 'ar';
  // Hindi written in English letters (Hinglish): a few everyday words no English sentence uses.
  if (HINGLISH_WORDS.test(text)) return 'hi';
  return undefined;
}

const HINGLISH_WORDS = /\b(hai|hain|nahi|kya|aaj|mujhe|bhai|kitne|kitna|rupaye|samose?|thoda|jaunga|bhej|diye|kar lo|ho gayi|raha|rahi|chai thandi|paise|abhi|yeh|wala|accha|kijiye|batata)\b/i;
