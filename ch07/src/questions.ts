// 問題は会員のデータではないので、D1 に置かず Worker と一緒に公開する。
export type Question = {
	id: string;
	topic: string;
	text: string;
	choices: string[];
	answer: number;
	explanation: string;
};

export const questions: Question[] = [
	{
		id: "q01",
		topic: "数",
		text: "1から10までの整数を全部足すと、いくつですか",
		choices: ["45", "50", "55", "60"],
		answer: 2,
		explanation: "1と10、2と9のように組にすると、11が5組できる。",
	},
	{
		id: "q02",
		topic: "数",
		text: "1時間は何秒ですか",
		choices: ["360秒", "1,200秒", "3,600秒", "6,000秒"],
		answer: 2,
		explanation: "60秒が60回で3,600秒。",
	},
	{
		id: "q03",
		topic: "数",
		text: "1辺が3cmの立方体の体積はどれですか",
		choices: ["9立方cm", "18立方cm", "27立方cm", "54立方cm"],
		answer: 2,
		explanation: "3×3×3で27。54は6つの面の面積の合計。",
	},
	{
		id: "q04",
		topic: "数",
		text: "2進数の 1010 を10進数で書くとどれですか",
		choices: ["5", "8", "10", "12"],
		answer: 2,
		explanation: "8の位と2の位が1なので、8＋2で10。",
	},
	{
		id: "q05",
		topic: "暦",
		text: "うるう年の2月は何日までありますか",
		choices: ["28日", "29日", "30日", "31日"],
		answer: 1,
		explanation: "ふだんは28日まで。うるう年は1日増える。",
	},
	{
		id: "q06",
		topic: "暦",
		text: "日本時間の午前9時は、協定世界時（UTC）では何時ですか",
		choices: ["午前0時", "午前3時", "正午", "午後6時"],
		answer: 0,
		explanation: "日本時間は協定世界時より9時間進んでいる。",
	},
	{
		id: "q07",
		topic: "暦",
		text: "4月、6月、9月に共通することはどれですか",
		choices: ["28日まで", "30日まで", "31日まで", "祝日がない"],
		answer: 1,
		explanation: "30日までの月は、4月、6月、9月、11月の4つ。",
	},
	{
		id: "q08",
		topic: "空と地面",
		text: "太陽にいちばん近い惑星はどれですか",
		choices: ["金星", "水星", "火星", "地球"],
		answer: 1,
		explanation: "太陽に近い順に、水星、金星、地球、火星と並ぶ。",
	},
	{
		id: "q09",
		topic: "空と地面",
		text: "北半球で、北極星が見える方角はどれですか",
		choices: ["東", "西", "南", "北"],
		answer: 3,
		explanation: "北極星は地球の自転の軸のほぼ延長にあり、北に見える。",
	},
	{
		id: "q10",
		topic: "空と地面",
		text: "水の化学式はどれですか",
		choices: ["CO2", "H2O", "O2", "NaCl"],
		answer: 1,
		explanation: "水素の原子2つと酸素の原子1つでできている。",
	},
	{
		id: "q11",
		topic: "言葉",
		text: "「右往左往」の意味に近いものはどれですか",
		choices: ["うろたえて動き回る", "まっすぐ進む", "左右が対称", "道が広い"],
		answer: 0,
		explanation: "あわてて、あちこちへ行ったり来たりする様子をいう。",
	},
	{
		id: "q12",
		topic: "言葉",
		text: "「けがの功名」の意味に近いものはどれですか",
		choices: ["努力が実る", "失敗が思わぬ良い結果になる", "けがを隠す", "名前が知れ渡る"],
		answer: 1,
		explanation: "過ちや何気ないことが、偶然よい結果を生むこと。",
	},
];

const byId = new Map(questions.map((question) => [question.id, question]));

export function findQuestion(id: string): Question | undefined {
	return byId.get(id);
}
