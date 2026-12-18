// A real receipt, copied from the live site on 18 Dec 2026 (GET /api/receipts/p__GumyLmCKjSY): the payment in the
// README's GIF. Kept in the page so the fair swap and "Check it yourself" work even when our server is off.
// Every value is exactly what the engine returned; nothing was edited.

import type { ReceiptRes } from '@/lib/contract';

export const RECEIPT: ReceiptRes = {
  "payment": {
    "id": "p__GumyLmCKjSY",
    "coin": "cwbtc",
    "taskId": "t_yxuUqDcI89QR",
    "question": "Where you live, can you pay for a bus ride with a bank card?",
    "amount": 300,
    "fee": 0,
    "payer": "server",
    "state": "paid",
    "paymentHash": "0x5046154513cbcf913df16b2f60f17cbe9cbbc93e75ac1857f599c7d605576d36",
    "payMs": 818,
    "createdAt": 1797579791449,
    "paidAt": 1797579792537,
    "aiGuess": null,
    "answer": true,
    "answerType": "yes_no",
    "options": null,
    "isDemoWorker": false,
    "basis": "answer",
    "workMs": 2791,
    "hourlyUsd": null,
    "minimumHourlyUsd": 8,
    "sure": null
  },
  "workerPubkey": "030f448fd32501b8189a2c825b148ee67cfe3a543721e8a8f0310963d1567278fc",
  "proof": {
    "invoice": "fibt3001pg7u5f06ukrczxzat8almjlxl76t8syj3j4ys97jfth7vzxz5udyd5jffsre9cztz4vrmjkm0se8l747fz8h8jgc5xzce5s0553a5r756hm0upkkva0gkz054l2xq08znc47tpur783slkjezhvhf46hvrelmsphm8gw7ajhj5k9hu5sz43h9cpyzn43y8y4zed6vydndzswjk0ck6cyepxh80lngz55fussj09k6knkvkq9m5rls3s9w5zajv757rskts992u0f5frus36ue9k2y5s59qwekmf79ya4w85vqcyws80348w7tyuq0fldgtdqrftq8pudw22l36emsxd07w3u6y6k4zknq9awq9jxfmeletq4fjs97gg8293dmrhs2rpmc3ychskd6fu67pyqtqjk5wel4vuqc5wyatffp3rhjyccfvg4t7380524qawxlykef0qxdkah4l58d28xrpwh26ev7xxt25ra2r3eeszcshuz2mqvu49hpfsqyyhswz",
    "paymentHash": "0x5046154513cbcf913df16b2f60f17cbe9cbbc93e75ac1857f599c7d605576d36",
    "preimage": "0xfd08f5f8b8090b3882e8f08a6d42009ad300bc5c435b36fdc1ef9e915aaf9360",
    "iv": "0xacfc52f475d940e4119129cd",
    "ciphertext": "0x5dfe5cfc1c61d0d34ae569c8a04ed5f50c1fd73663983fc72a0cd9cf3fb2514cca8a7dc036b4c266a8d523639d8e0d7ae67b5dd6871386fa6143d0489f3d55dd5f83209e00989f28adb63de9f475eeffe28a49ab3400a29dc5a9c4281f3a9297fbf0406e"
  }
};

/** The totals the live list returned on the same day: shown only when the live list cannot be reached. */
export const SAVED_TOTALS = { paid: 598, byPeople: 519, byDemo: 79, medianPayMs: 163, on: '18 Dec 2026' };
