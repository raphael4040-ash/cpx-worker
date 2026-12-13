/**
 * "키 없이" 면담의 진찰 단계를 모델 없이 처리한다.
 *
 * 진찰 소견은 케이스를 뽑을 때 이미 확정돼 있어서(확률 소견까지) 모델이 할 일은 학생이 말한
 * 진찰 동작에 맞는 소견을 골라 읽어 주는 것뿐이다. 그런데 진찰 한 턴마다 시스템 프롬프트
 * (평균 5,400자)와 대화 전체를 다시 보내야 해서 진찰 단계가 면담 비용의 상당 부분을 먹었다.
 * 여기서 학생 말을 소견 이름에 맞춰 보고, 확실히 맞는 것만 바로 돌려준다. 애매하면 null —
 * 호출부가 지금처럼 모델에 넘긴다. 틀린 소견을 주는 것보다 모델에 넘기는 편이 낫다.
 *
 * 런타임 의존이 없어서 test/peMatch.test.mjs 가 그대로 import 한다.
 */

// 학생이 쓰는 말 → 소견 이름에 쓰인 말. 소견 이름 쪽 낱말로 모은다.
// 자세를 바꿔 재는 말 — 기립 혈압(아래 SYNONYMS)과 활력징후 구별(VITALS_SPECIAL)에 함께 쓴다.
const POSTURE = "기립|일어[서선설나난났]|(?<![가-힣])선\\s*(?:자세|상태)|서\\s*있|(?<![가-힣])서서|누웠다|누운\\s*(?:자세|상태)|자세를?\\s*바꿔";
const SYNONYMS = [
  [/배|복부|아랫배|윗배|명치/, ["복부"]],
  // "태아 심음"·"아기 심장 소리"는 산모의 심장이 아니다 — 같이 잡으면 태아 심음을 들었는데 산모의 "심장 청진" 소견이 딸려 나왔다.
  [/(?<!(?:태아|아기)\s?)(?:심장|심음)/, ["심음", "심장"]],
  [/폐|숨소리|호흡음/, ["폐음", "폐", "호흡음"]],
  [/갑상[선샘]/, ["갑상선", "갑상샘"]],
  [/목\s*(뒤|덜미)|뒷목/, ["경부", "목"]],
  // "자궁경부"의 경부는 목이 아니다 — 목으로 잡으면 "자궁경부 운동 압통" 같은 정확한 이름도 못 맞춘 부위로 보아 모델에 넘어갔다.
  // 손목·발목·목소리의 "목"도 목이 아니다 ("손목을 움직여 보겠습니다"에 "목 시진"이 나왔다).
  [/(?<![손발])목(?!구멍|\s*안|소리)|(?<!자궁\s?)경부/, ["경부", "목"]],
  [/다리|하지/, ["하지"]],
  [/종아리/, ["종아리", "하지"]],
  [/부었|부종|붓/, ["부종"]],
  [/결막|눈꺼풀\s*안|아래\s*눈꺼풀/, ["결막"]],
  [/공막|흰자/, ["공막"]],
  [/동공/, ["동공"]],
  // "젖혀 보세요"·"굽혀 보세요" 안의 "혀"는 혀가 아니다 — 손목·허리 진찰에 구강 소견이 나갔다(2026-11-29).
  [/입\s*안|입안|구강|(?<![가-힣])혀/, ["구강"]],
  // "점막을 보겠습니다" — 탈수를 보는 구강 점막이다. 사전에 없어서 "피부 탄력과 점막을 보겠습니다"에 피부 탄력만 답하고
  // 점막(카드의 "구강 점막: 약간 건조")이 조용히 빠졌다(2026-12-03 다뇨 면담). 질·자궁경부·코 점막은 아니다.
  [/(?<!(?:질|자궁\s?경부|코|비강)\s?)점막/, ["구강", "점막"]],
  [/편도|목\s*안|인두|목구멍/, ["인두", "인후", "편도"]],
  [/청력|속삭임/, ["청력"]],
  [/림프절|멍울/, ["림프절"]],
  [/겨드랑이|액와/, ["액와", "겨드랑이"]],
  [/사타구니|서혜/, ["서혜부"]],
  [/쇄골/, ["쇄골상"]],
  [/옆구리|늑골척추각|CVA|등.*두드/i, ["늑골척추각"]],
  // 손을 떼는 동작만 반발통이다 — "떼" 한 글자로 잡으면 "청진기를 떼겠습니다"에 반발통 소견이 나왔고,
  // "손을 뗄 때"는 활용형이라 못 잡아 "복부 시진"이 대신 나왔다.
  [/반발통|(?:손|눌렀|누른|눌러).{0,12}(?:떼|뗄|뗐)/, ["반발통"]],
  [/간\b|간을|간 /, ["간"]],
  [/비장/, ["비장"]],
  [/직장|항문/, ["직장", "항문"]],
  [/수지\s*검사|직장\s*수지|손가락\s*(?:으로\s*)?(?:직장|항문)|직장\s*(?:진찰|검사)/, ["직장", "수지검사"]],
  // "항문 진찰"은 보는 것(항문 주위)과 손가락 검사(직장 수지검사)를 함께 가리킨다 — 수지검사만 돌려주면
  // 치핵 시나리오의 핵심 소견("항문 주위: 치핵 덩어리")이 빠졌다.
  [/항문\s*(?:진찰|검사)/, ["수지검사", "주위"]],
  [/항문\s*(?:주위|주변|시진)|항문을?\s*(?:보|살펴)/, ["주위"]],
  // 동공·대광·각막·구역 반사는 힘줄 반사가 아니다 — "동공 반사 보겠습니다"에 심부건반사가 딸려 나갔다.
  [/(?<!(?:동공|대광|각막|구역|빛|바빈스키|발바닥)\s?)(?:건)?반사/, ["반사", "심부건반사"]],
  // 손가락-코 검사는 소뇌 진찰이다 — "손가락으로 코 만져 보세요"에 손가락 피부 소견(레이노)이 나갔다.
  [/손가락\s*(?:으로|끝으로)?\s*코|손가락코|코\s*에서\s*손가락/, ["소뇌", "손가락코"]],
  [/바빈스키/, ["바빈스키", "발바닥"]],
  // 사람 이름이 붙은 진찰은 공부 탭 '진찰 방법'에서 한글로 가르친다 — 카드에는 영문으로 적힌 것이 많다(2026-11-30).
  [/소뇌|손가락\s*코|발뒤꿈치\s*정강/, ["소뇌", "소뇌기능"]],
  [/뇌\s*신경|脳神経|CN\s*검사/i, ["뇌신경"]],
  [/케르니그|Kernig/i, ["Kernig", "케르니그"]],
  [/브루진스키|Brudzinski/i, ["Brudzinski", "브루진스키"]],
  [/롬베르[크그]|Romberg/i, ["Romberg", "롬베르크", "롬베르그"]],
  [/머피|Murphy/i, ["Murphy", "머피"]],
  [/맥버니|McBurney/i, ["McBurney", "맥버니"]],
  [/맥머리|McMurray/i, ["McMurray", "맥머리"]],
  [/라흐만|Lachman|전방\s*당김|앞\s*서랍/i, ["Lachman", "라흐만", "전방", "당김"]],
  [/호만|Homan/i, ["Homan", "호만"]],
  // 손목·발등 맥박을 양쪽으로 짚는 것은 말초 맥박 진찰이다. 사전에 없어서 "양쪽 손목 맥박을 동시에 만져 보겠습니다"가
  // 활력징후(맥박 수)로 읽혀 대동맥박리의 핵심 소견("우측 요골동맥이 약하게 만져짐")이 빠졌다(2026-12-08 밤 면담 점검).
  [/(?:손목|요골|발등|족배|말초|양쪽|양측|좌우)\s*(?:동맥\s*)?(?:의\s*)?맥박|맥박을?\s*(?:양쪽|양측|좌우)|요골\s*동맥/, ["말초", "동맥", "맥박"]],
  // "맥박을 만져 보겠습니다" — 카드의 "맥박 촉진"(심방세동의 불규칙 맥 등) 칸. 그런 칸이 없으면 못 맞춘 부위로 남아 활력징후로 넘어간다.
  [/맥박/, ["맥박"]],
  // "힘을 빼세요", "힘드시면", "힘을 줘 보세요"는 근력 검사가 아니다.
  [/근력|힘(?!을?\s*(?:빼|주|줘)|들|드)/, ["근력"]],
  [/감각/, ["감각"]],
  [/걸어|걸음|보행/, ["보행"]],
  [/피부/, ["피부"]],
  // "손 떨림과 땀을 보겠습니다" — 땀·떨림이 사전에 없어서 못 맞춘 부위로 잡히지 않았다. 그래서 "손 떨림"·"갑상선 촉진"만 맞춘 채
  // 땀(카드의 "피부: 식은땀이 배어 있다")이 조용히 빠졌다(2026-12-04 트라마돌·다낭신 면담). 사전에 두면 못 맞출 때 모델에 넘긴다.
  [/땀|발한/, ["땀", "발한", "피부"]],
  [/떨림|떨리|진전/, ["떨림", "진전"]],
  // "비중격과 눈을 보겠습니다"에 비중격만 답하고 눈이 빠졌다(2026-12-04 부비동염). 눈을 감는 동작(롬베르크 등)은 진찰 부위가 아니다.
  [/(?<![가-힣])눈(?!을?\s*감|물|썹|앞)/, ["눈", "안구", "안검"]],
  // "복수 확인과 손을 보겠습니다"에 복수만 답하고 손이 빠졌다(2026-12-04 고령 음주). 손을 떼는 동작(반발통)·손목·손가락은 따로다.
  [/(?<![가-힣])손(?!목|가락|등|바닥|을?\s*(?:떼|뗄|뗐|앞으로|뻗|내밀|올려))/, ["손"]],
  [/관절/, ["관절"]],
  // "관절 움직여볼게요" — 소견 이름은 "관절 운동범위"로 적혀 있다. 아주 좁게만 잡는다:
  // 카드의 "관절 운동범위"는 아픈 관절 하나(대개 무릎)를 적은 것이라, "손가락 관절 움직여 볼게요",
  // "다른 관절도 움직여 볼게요"에 이 소견을 주면 다른 관절에 무릎 소견을 읽어 주게 된다. 그 밖의 부위 낱말
  // (이 사전에 없어서 못 맞춘 부위로도 잡히지 않는 말)이 하나라도 있으면 잡지 않고 모델에 넘긴다.
  [/^(?!.*(?:무릎|손|발|어깨|팔|다리|허리|목|엉덩|고관절|턱|척추|다른|반대|양쪽|왼|오른)).*(?:운동\s*범위|관절(?:을|를|도)?\s*(?:좀\s*)?(?:움직|굽|구부|펴))/, ["운동범위"]],
  [/경정맥|목정맥/, ["경정맥", "경정맥압"]],
  // 누운 자세에서 선 자세로 바꿔 재는 혈압은 카드의 "기립 혈압"·"기립 활력징후" 칸이다. "일어선 상태로 혈압도 재겠습니다"가
  // 활력징후 숫자로 읽혀 갈색세포종의 핵심 소견(일어서면 수축기압이 떨어지고 어지러움)이 빠졌고, "누웠다가 일어서서 혈압",
  // "일어서서 혈압 재볼게요"는 "혈압" 낱말이 칸에 안 맞아 모델로 넘어갔다(2026-12-12 최근 카드 면담 검수).
  [new RegExp(`(?:${POSTURE})[^.?!]{0,24}(?:혈압|활력\\s*징후|바이탈)|(?:혈압|활력\\s*징후|바이탈)[^.?!]{0,24}(?:${POSTURE})`), ["기립", "혈압", "활력징후"]],
  [/기립|일어[서선설나난났]/, ["기립"]],
  // 귀 안을 들여다보는 동작만 이경검사다 — "귀가 잘 들리는지"(청력), "귀 뒤를 눌러"(유양돌기)는 아니다.
  [/귀\s*(?:안|속)|귀를?\s*(?:들여다|살펴|보겠|볼게|봐)|귓속|고막|이경/, ["이경검사", "고막"]],
  [/안저/, ["안저검사", "안저"]],
  [/유방|가슴\s*(덩이|멍울|촉진)/, ["유방"]],
  // 앞가슴벽을 눌러 보는 것은 흉벽 압통이다. 사전에 없어서 "유방 시진과 촉진, 앞가슴벽을 눌러 보겠습니다"에서 빠졌다(2026-12-03).
  // "갈비뼈 아래"(우상복부)는 흉벽이 아니라서 넣지 않는다.
  [/흉벽|가슴\s*벽|앞가슴/, ["흉벽", "가슴벽"]],
  // 유방을 들어 올리고 그 아래 흉벽을 누르는 진찰 — 소견 이름이 "유방 조직을 들어올린 상태의 압통"처럼 조사가 붙어 있어 낱말로 안 잡혔고,
  // 대신 "유방 촉진(양측): 압통 없음"이 나가 흉벽통 소견이 뒤집혔다(2026-12-03 흉벽통 면담).
  // "유방을 들어 옮긴 상태로"의 "옮긴"이 "옮기"에 안 맞아 유방 촉진(압통 없음)이 대신 나갔다(2026-12-12 최근 카드 면담 검수).
  // "유방을 들고/들어서/옆으로 밀어 두고/젖히고 그 아래(흉벽)를 누르는" 말도 같은 진찰이다. 아래·흉벽 말이 없으면 그냥 유방 촉진으로 둔다.
  [/들어\s*올리|들어올리|들어\s*옮|들어\s*올린|들어올린|^(?=.*(?:흉벽|가슴\s*벽|아래|밑|갈비|늑))(?:.*?)(?:유방|가슴)(?:\s*조직)?(?:을|를)?\s*(?:손으로\s*)?(?:들고|들어서|(?:옆|위)(?:으로|쪽으로)\s*(?:밀|젖히|옮기|옮겨|치우)|밀어\s*(?:두|놓|올리)|젖히|젖혀|치우|치워)/, ["유방", "조직을", "들어올린", "상태의", "압통"]],
  // 골반 진찰 — 소견 이름이 "골반 진찰(양손 진찰)" 처럼 괄호 안에 있어 낱말로 안 잡힌다. 이 말이 사전에 없으면 "자궁과 부속기를 촉진"이
  // "부속기"만 맞은 채 일부만 답해 자궁 소견이 조용히 사라졌다(2026-11-05). 사전에 두면 못 맞춘 부위로 보아 모델에 넘긴다.
  // 자궁저·자궁경부는 따로 쓰이는 소견 이름이라 뺀다.
  [/자궁(?!저|\s*경부|\s*바닥)|양손|쌍합/, ["자궁", "양손"]],
  // "자궁 수축 있는지 만져볼게요" — 이 말이 없으면 "자궁 압통"만 맞아 수축 소견이 빠졌다.
  [/수축(?!기)/, ["수축"]],
  // 진찰 동작
  // "흔들어 보겠습니다"·"만들어 볼게요" 안의 "들어 보"는 듣는 동작이 아니다 — 진탕음을 보려고 배를 흔들었는데 "복부 청진"이 나갔다(2026-11-29).
  [/청진|(?<![흔만])들어\s*보|(?<![흔만])들어볼|소리/, ["청진"]],
  // 배를 흔들어 출렁이는 소리(진탕음, 위출구 폐쇄). 팔 흔들림(보행) 같은 다른 "흔들"은 잡지 않는다.
  [/(?:배|복부|윗배|명치)[^.?!]{0,12}흔들|출렁|진탕음/, ["진탕음"]],
  // "흉벽 누르기"의 "누르"도 누르는 동작이다(2026-12-03 흉벽통 면담).
  [/촉진|눌러|누르|만져|눌러보/, ["촉진"]],
  [/타진|두드려|두드리/, ["타진"]],
  [/시진|살펴/, ["시진"]],
];
// "들어볼게요", "눌러 보겠습니다"의 "보겠/볼게"는 시진이 아니다 — 다른 동작 낱말이 없을 때만 시진으로 본다.
const WEAK_INSPECT = /볼게|봐도|보겠/;

// 소견 이름에서 떼어 볼 낱말 단위. "복부 촉진" → [복부, 촉진], "인지 — 지남력" → [인지, 지남력].
function keyTokens(key) {
  return key
    .replace(/\(.*?\)/g, " ")
    .split(/[\s·—\-,/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1);
}

const ACTIONS = new Set(["청진", "촉진", "타진", "시진"]);
// 소견 이름 끝의 "검사"·"징후"는 부위가 아니다 — "안저 검사" 칸에 "검안경으로 안저 보겠습니다"가 맞지 않았다.
// "뇌신경 진찰" 칸에 "뇌신경 검사를 하겠습니다"가 맞지 않아 Gemma 가 소견 대신 "(뇌신경 검사를 시행합니다. 안면 근육…)"을 지어냈다
// (2026-12-11 회귀 점검, 소뇌경색 어지럼) — "진찰"도 부위가 아닌 꼬리말로 본다.
const GENERIC_PARTS = new Set(["검사", "징후", "검사법", "진찰"]);

// 소견 이름의 괄호 안 낱말과 괄호를 뗀 이름. "유방 촉진(환측)" → "환측", "유방 촉진".
const qualOf = (k) => ((/\((.*?)\)/.exec(k) || [])[1] || "").trim();
const baseOf = (k) => k.replace(/\(.*?\)/g, "").trim();
// 쪽만 가리키는 괄호 말 — 이것만으로는 어느 부위인지 모른다.
const SIDE_WORD = /측|쪽|반대|좌|우|양/;
// 낱말 중간이 아닌 곳에서 시작하는지("멍울"의 "멍"처럼 다른 낱말 속에 든 것은 버린다).
function atWordStart(text, word) {
  for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
    if (i === 0 || !/[가-힣A-Za-z]/.test(text[i - 1])) return true;
  }
  return false;
}
// 부위 전체를 한 칸에 적은 소견. 시진·촉진·청진 결과가 한꺼번에 들어 있어서, 학생이 한 동작만
// 했는데 다른 동작의 결과까지 드러난다. 이런 칸은 모델에 넘겨 해당 동작만 골라 말하게 한다.
const BROAD = new Set(["복부", "목", "하지", "피부", "손", "얼굴", "눈", "머리", "사지", "흉곽", "척추", "유방", "부종", "림프절", "관절", "흉부"]);

/**
 * 학생 말에서 낱말 묶음을 만든다. 묶음 하나는 학생이 한 말 하나(예: "폐", "목구멍")에 해당하는
 * 소견 이름 쪽 낱말들이다 — 같은 말이 인두/인후처럼 여러 이름으로 불리기 때문에 묶어 둔다.
 */
function conceptGroups(text) {
  const groups = SYNONYMS.filter(([re]) => re.test(text)).map(([, words]) => words);
  // 반발통도 동작이다 — "손을 뗄 때 아픈지 보겠습니다"의 "보겠"을 시진으로 읽지 않는다.
  const acted = groups.some((g) => g.some((w) => ["청진", "촉진", "타진", "반발통", "진탕음"].includes(w)));
  if (!acted && WEAK_INSPECT.test(text) && !groups.some((g) => g.includes("시진"))) groups.push(["시진"]);
  // 누르거나 두드려 보는 동작은 "…압통" 소견을 찾는 것이다("등 두드려 볼게요" → 늑골척추각 압통).
  if (groups.some((g) => g.includes("촉진") || g.includes("타진"))) groups.push(["압통"]);
  return groups;
}

/** 학생 말에서 소견 이름 쪽 낱말 집합을 만든다. */
function concepts(text) {
  return new Set(conceptGroups(text).flat());
}

/** 학생이 진찰 동작이 아니라 허락을 구하거나 설명하는 말이면 환자 반응이 필요하다 — 모델에 넘긴다. */
const ASKING = /(될까요|괜찮으|괜찮을|해도 되|하셔도|동의|설명|불편하시면|아프시면|\?)\s*\)?\s*$/;
// 문장 끝이 아니어도 허락을 구하는 말 — "배와 옆구리를 보고 만져볼 텐데 괜찮으실까요? 불편하면 말씀해 주세요."는
// 끝이 "주세요."라서 ASKING 에 안 걸려 늑골척추각 압통이 진찰 전에 나갔다(2026-12-08 밤 면담 점검).
export const CONSENT_ASK = /(될까요|되겠습니까|되나요|괜찮으(?:시|세|실)|괜찮을까요|괜찮겠|해도\s*되|봐도\s*되|허락|동의)/;
// 진찰을 마친 뒤의 설명 — 진단·검사·치료를 말하며 소견 이름("양팔 혈압 차이가 있어서")을 꺼내도 진찰 동작이 아니다.
// "진찰해 보니 … 뇌졸중이 가장 걱정됩니다 … 구별해야 합니다", "코 안을 보니 … 종양 가능성을 꼭 확인해야 합니다",
// "배를 만져 보니 … 담낭염이 가장 걱정됩니다"가 진찰로 읽혀 소견 괄호를 다시 냈다(2026-12-11 회귀 점검) — 결과를 알려 주는 말("보니")과
// 걱정·감별·추정의 말도 설명으로 본다.
export const EXPLAINING = /(의심|가능성|진단(?:은|이|으로|명)|때문에|때문인|있어서|보여서|보입니다|생각됩니다|생각합니다|생각돼요|추정됩니다|판단됩니다|같습니다|걱정(?:됩니다|돼요|이\s*됩니다|스럽습니다)|(?:구별|감별)(?:해야|이\s*필요|할\s*필요|하려|하기)|보니(?=[\s,.]|$)|봤더니|진찰\s*(?:결과|소견)|설명드리|치료|입원|수술(?:이|을)\s*(?:필요|해야|받)|처방|약을\s*(?:드리|쓰|처방))/;
// 진찰 손동작 없이 검사·처치 계획만 말하는 턴 — "소변 검사와 복부 CT를 찍어 보겠습니다. 요관에 돌이 있을 수 있어요.
// 진통제 먼저 드리고 … 수고하셨습니다."가 "보겠"에 걸려 진찰 턴으로 읽혀, 환자가 설명에 반응하지 않고
// "(복부 시진: 팽만 없음)"을 다시 냈다(2026-12-13 Gemma 복통 면담). 청진·촉진 같은 손동작 낱말이 함께 있으면 진찰로 둔다.
// 검사 이름만 말한 턴("피검사와 영상 검사를 해서 원인을 확인하겠습니다")은 진찰 지시문의 "결과는 이 자리에서 제공되지 않습니다"
// 안내가 맞으니 그대로 두고, 처치·안전망·끝인사가 함께 있어 환자가 설명에 반응해야 하는 턴만 고른다.
const TEST_PLAN = /(?:CT|MRI|엑스레이|X-?ray|초음파|심전도|내시경|(?:피|혈액|소변|가래|객담)\s*검사)/i;
const WRAP_UP = /(진통제|수액|수고하셨습니다|있을\s*수\s*있(?:어요|습니다|겠)|말씀해\s*주세요|(?:병원|응급실)에?\s*(?:바로\s*)?오세요|결과(?:가|는)?\s*나오면|다시\s*설명)/;
const HANDS_ON = /(청진|촉진|타진|시진|눌러|누르|만져|두드|안진|반사|근력|감각|동공|들어\s*올|굽혀|숙여|걸어|따라\s*(?:해|하)|롬버그|손가락|재\s*보|잴게|재겠|측정|들어\s*볼|들어\s*보)/;
export function isPlanOnlyTurn(text) {
  const t = String(text || "");
  return TEST_PLAN.test(t) && WRAP_UP.test(t) && !HANDS_ON.test(t);
}

/**
 * 학생 말에 맞는 소견을 찾는다. 확실할 때만 [{key, text}] 를, 아니면 null 을 돌려준다.
 *   - 소견 이름이 학생 말에 그대로 있으면(예: "Murphy 징후", "늑골척추각 압통") 그것.
 *   - 소견 이름의 부위 낱말이 맞고, 동작 낱말이 있으면 그것도 맞는 소견 전부.
 *     한 문장에 부위를 여럿 말하면("목구멍 시진하고 폐 청진") 각각의 소견을 모두 돌려준다.
 *   - 맞는 것이 너무 많으면(4개 이상) 무엇을 했는지 애매하다 — null.
 *   - 학생이 말한 부위 중 하나라도 맞는 소견이 없으면 null — 일부만 답하면 나머지 진찰이
 *     조용히 사라진다. 소견에 없는 진찰은 모델이 "특이소견 없음"으로 답한다.
 */
// "양쪽 팔 혈압", "두 팔 혈압"은 카드의 "양팔 혈압" 칸이다 — 띄어 쓰거나 "쪽"을 넣으면 이름이 안 맞아 모델로 넘어갔고,
// 모델은 양팔 값을 지어내며 좌우를 뒤집었다(2026-12-08 밤 면담 점검, 대동맥박리).
const ARMS = /양\s*쪽\s*팔|양\s+팔|두\s*팔|좌우\s*팔|팔\s*양쪽/g;
export function matchFindings(text, findings) {
  if (!text || !findings || ASKING.test(text.trim())) return null;
  text = text.replace(ARMS, "양팔");
  const keys = Object.keys(findings);
  const matched = new Set();
  const direct = keys.filter((k) => {
    const base = k.replace(/\(.*?\)/g, "").trim();
    if (base.length < 3 || BROAD.has(base)) return false;
    // 낱말 중간에서 시작하는 일치는 버린다 — "팔·손목 시진" 안의 "목 시진"이 그대로 맞아 목 소견이 딸려 나왔다.
    for (let i = text.indexOf(base); i !== -1; i = text.indexOf(base, i + 1)) {
      if (i === 0 || !/[가-힣A-Za-z]/.test(text[i - 1])) return true;
    }
    return false;
  });
  if (direct.length && direct.length <= 3) direct.forEach((k) => matched.add(k));

  // 괄호 안 낱말만 말해도 그 칸이다("점상출혈 볼게요" → "피부(점상출혈)", "간질환 징후" → "피부(간질환 징후)").
  // 한 글자("멍")나 쪽을 가리키는 말("환측", "반대쪽")은 그것만으로 칸을 정하지 않는다.
  for (const k of keys) {
    const q = qualOf(k);
    if (q.length >= 2 && !SIDE_WORD.test(q) && atWordStart(text, q)) matched.add(k);
  }

  const groups = conceptGroups(text);
  const have = new Set(groups.flat());
  for (const key of keys) {
    const toks = keyTokens(key);
    const parts = toks.filter((t) => !ACTIONS.has(t) && !GENERIC_PARTS.has(t));
    const acts = toks.filter((t) => ACTIONS.has(t));
    if (!parts.length || (BROAD.has(key) && !acts.length)) continue;
    // 부위 낱말은 전부 맞아야 한다("간 촉진"에 "복부를 눌러"가 걸리지 않게).
    if (!parts.every((t) => have.has(t))) continue;
    // 동작 낱말이 있으면 학생이 한 동작과 같아야 한다("복부 청진" ≠ "배를 눌러").
    if (acts.length && !acts.some((t) => have.has(t))) continue;
    matched.add(key);
  }

  // 괄호를 뗀 이름이 같은 칸들("피부(멍)"/"피부(점상출혈)", "유방 촉진(환측)"/"유방 촉진(반대쪽)") 가운데
  // 학생이 괄호 안 낱말까지 짚어 말한 칸이 있으면 그 칸만 남긴다 — 묻지 않은 쪽 소견까지 나갔다.
  const named = [...matched].filter((k) => qualOf(k) && text.includes(qualOf(k)));
  if (named.length) {
    const namedBases = new Set(named.map(baseOf));
    for (const k of [...matched]) if (qualOf(k) && !named.includes(k) && namedBases.has(baseOf(k))) matched.delete(k);
  }

  // 소견 이름을 그대로 말했으면("자궁 수축 촉진", "공막·피부") 같은 부위라서 덩달아 걸린 칸("자궁 압통",
  // "피부(간질환 징후)")은 뺀다. 학생이 다른 부위도 말했다면 그 칸은 부위 낱말이 달라 남는다.
  const exact = [...matched].filter((k) => direct.includes(k) || named.includes(k));
  if (exact.length) {
    const said = new Set(exact.flatMap(keyTokens));
    // 그 부위에 동작을 한 것이면 그 부위의 세부 칸은 함께 나온다 — "심음 청진"에는 "심음(제2심음)"도 들린다.
    const actedParts = new Set(
      exact.filter((e) => keyTokens(e).some((t) => ACTIONS.has(t))).flatMap((e) => keyTokens(e).filter((t) => !ACTIONS.has(t)))
    );
    for (const k of [...matched]) {
      if (exact.includes(k) || actedParts.has(baseOf(k))) continue;
      // 학생이 그 부위에 다른 동작도 했으면 그 동작의 칸은 남긴다 — "유방 시진과 촉진"에서 "유방 시진"이 이름 그대로 맞았다고
      // "유방 촉진(우측)"까지 지워 시진만 답했다(2026-12-03 주기적 유방통 면담).
      const kActs = keyTokens(k).filter((t) => ACTIONS.has(t));
      if (kActs.some((t) => have.has(t) && !said.has(t))) continue;
      const parts = keyTokens(k).filter((t) => !ACTIONS.has(t) && t !== "압통");
      if (parts.length && parts.every((t) => said.has(t))) matched.delete(k);
    }
  }
  // 유방을 들어 올린 채 누른 소견이 맞았으면 그냥 유방을 만진 칸("유방 촉진(양측)")은 뺀다 — 같은 동작의 다른 답이다.
  if ([...matched].some((k) => keyTokens(k).includes("들어올린"))) {
    for (const k of [...matched]) if (baseOf(k) === "유방 촉진") matched.delete(k);
  }
  if (!matched.size || matched.size > 4) return null;

  // "유방 촉진(반대쪽)"처럼 정상 쪽만 적은 소견 하나만 맞았으면 일부만 답하는 것이다 — 병변 쪽 소견은 다른 이름
  // ("덩이 위치·크기·경계…")으로 적혀 있어, "유방을 촉진하겠습니다"에 "종괴나 압통 없음"만 돌려줘 덩이가 없는 것처럼 보였다
  // (유방덩이 카드의 섬유샘종·유방암·유방고름집). 학생이 그쪽을 짚어 말한 경우가 아니면 모델에 넘긴다.
  const OTHER_SIDE = /반대|건측|정상\s*측|대측/;
  const otherOnly = [...matched].every((k) => OTHER_SIDE.test((/\((.*?)\)/.exec(k) || [])[1] || ""));
  if (otherOnly && !OTHER_SIDE.test(text)) return null;

  // 학생이 말한 부위마다 맞춘 소견이 하나는 있어야 한다.
  // 괄호 안 낱말("복부 촉진(수축 외)"의 수축)도 학생 말을 덮은 것으로 친다.
  const covered = new Set([...matched].flatMap((k) => [...keyTokens(k), ...qualOf(k).split(/[\s·]+/).filter(Boolean)]));
  // 반발통은 배에서 보는 소견이다 — "배에서 손을 뗄 때 아픈지"의 "배"를 못 맞춘 부위로 치지 않는다.
  if (covered.has("반발통")) covered.add("복부");
  // 진탕음도 배를 흔들어 듣는 소견이다 — "배를 흔들어 보겠습니다"의 "배"를 못 맞춘 부위로 치지 않는다.
  if (covered.has("진탕음")) covered.add("복부");
  const isAction = (g) => g.every((w) => ACTIONS.has(w) || w === "압통");
  // 소견 이름을 그대로 말한 부분은 이미 답한 것이다 — 그 안의 낱말("하지직거상검사"의 하지, "목동맥 청진"의 목,
  // "항문직장진찰"의 항문)을 따로 못 맞춘 부위로 세면 이름을 정확히 말했는데도 모델로 넘어갔다.
  // 단, 그 낱말이 이름 안에 실제로 들어 있고 이름 밖에서는 다시 나오지 않을 때만이다 — "손가락으로 코 만져"의
  // 손가락코(소뇌)는 "손가락" 칸 이름에 없으니 그대로 못 맞춘 부위다.
  const names = [...matched].filter((k) => direct.includes(k)).map(baseOf).sort((a, b) => b.length - a.length);
  let rest = text;
  for (const n of names) rest = rest.split(n).join(" ");
  const inRest = new Set(conceptGroups(rest).map((g) => g.join()));
  const inName = (g) => !inRest.has(g.join()) && g.some((w) => names.some((n) => n.includes(w)));
  const missed = groups.filter((g) => !isAction(g) && !g.some((w) => covered.has(w)) && !inName(g));
  if (missed.length) return null;
  return [...matched].map((key) => ({ key, text: findings[key] }));
}

/** 학생이 활력징후를 재겠다고 했을 때의 답 — 활력징후만 괄호로. */
export function vitalsReply(vitals) {
  if (!vitals || !("sbp" in vitals)) return null;
  return `(혈압 ${vitals.sbp}/${vitals.dbp} mmHg, 맥박 ${vitals.hr}회/분, 호흡 ${vitals.rr}회/분, 체온 ${vitals.temp}℃, 산소포화도 ${vitals.spo2}%)`;
}

// 카드 작성자가 소견 값 끝에 괄호로 적어 둔 메모("…(수치는 뽑은 활력징후에 맞춘다)", "…(값은 슬롯에서)").
// 모델이 문장을 다시 쓸 때는 가려졌지만, 서버가 값을 그대로 읽어 주면 학생에게 그대로 보인다.
const AUTHOR_NOTE = /\s*\([^()]*(?:맞춘다|맞춰|뽑은|슬롯|채운다|채워|작성자|모델이|프롬프트)[^()]*\)/g;

/** 소견 값이 활력징후 값을 가리키면("차이는 활력징후의 양팔 수축기압 차이 값") 숫자로 채운다. 지시문(interviewPrompt.js)도 같은 함수를 쓴다. */
export function fillVitalsRefs(text, vitals) {
  const t = String(text);
  if (vitals && "armDiff" in vitals && /양팔 수축기압 차이/.test(t)) return t.replace(/\(차이는[^)]*\)/, `(차이 ${vitals.armDiff} mmHg)`);
  return t;
}

/** 맞춘 소견을 서술자 톤으로 붙인다. 양팔 혈압 차이처럼 활력징후 값을 가리키는 소견은 숫자를 채운다. */
export function findingsReply(matches, vitals) {
  return matches
    .map(({ key, text }) => {
      let t = String(text);
      t = fillVitalsRefs(t, vitals);
      t = t.replace(AUTHOR_NOTE, "").trim();
      return `(${key}: ${t})`;
    })
    .join("\n");
}

// 활력징후를 재겠다는 말. 기립 혈압·양팔 혈압·안정 후 재측정은 카드에 따로 적힌 소견이라 여기서 잡지 않는다.
const VITALS_WORDS = /활력\s*징후|바이탈|혈압|맥박|체온|호흡수|산소\s*포화도/g;
// 재는 동작이 있어야 한다 — "혈압이 높으셔서 걱정이네요" 같은 말에 활력징후를 읽지 않는다.
const VITALS_VERB = /재|잴|측정|확인|체크|볼게|보겠|봐|보고|부터/;
const VITALS_SPECIAL = new RegExp(`${POSTURE}|누워|양팔|양쪽|양측|좌우|두\s*팔|반대|다시|재측정|안정\s*후|분\s*쉬|팔\s*혈압|손목|요골|발등|족배|말초|동시에`);
/** 이 말(한 마디)이 활력징후만 재겠다는 말인가 — 다른 진찰 부위가 섞여 있으면 아니다. */
export function isVitalsAsk(text) {
  const t = String(text || "");
  if (!new RegExp(VITALS_WORDS.source).test(t) || VITALS_SPECIAL.test(t) || !VITALS_VERB.test(t)) return false;
  return !conceptGroups(t.replace(VITALS_WORDS, " ")).some((g) => !g.every((w) => ACTIONS.has(w) || w === "압통"));
}

/**
 * 한 번에 말한 진찰을 마디로 나눈다 ("…보겠습니다. 그리고 …촉진하겠습니다", "다리를 눌러 보고, 피부 탄력과 …").
 * "유방 시진과 촉진"처럼 동작만 이어 붙인 말은 한 마디로 둔다 — 나누면 뒤쪽에 부위가 없다.
 */
export function examClauses(text) {
  return String(text || "")
    .split(/[.!?。]+\s*|\s*[,，]\s*|\s*(?:그리고|그다음|그\s*다음에?|다음으로|또)\s+|(?<=(?:보|하|재|듣|눌러|만져|두드려|봐)고)\s+/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2 && !/^(?:그리고|그럼|자|네)$/.test(c));
}

/**
 * 진찰 단계에서 모델 없이 답할 수 있으면 그 답을, 아니면 null.
 *   - "진찰" 신호 → 진찰 시작 안내(PE_START_REPLY). "활력징후 측정하겠습니다"처럼 활력징후만 재는 말 → 활력징후 숫자.
 *     (모델이 "(활력징후 측정: 특이소견 없음)"이라고 숫자를 빼고 답한 일이 있었다 — 2026-12-03 다뇨 면담.)
 *   - 여러 진찰을 한 번에 말했으면 마디마다 맞춰 보고, 모든 마디가 확실할 때만 모아서 답한다.
 *     한 마디라도 애매하면 전체 문장으로 예전처럼 맞춰 보고(활력징후가 섞였으면 그것도 안 하고) 모델에 넘긴다.
 */
/**
 * "진찰" 신호의 고정 답. 활력징후는 면담 화면 지시문에 늘 떠 있어서 다시 읽지 않는다(2026-12-08 사용자 결정).
 * 학생이 "활력징후 재겠습니다"처럼 재겠다고 하면 그때 숫자를 답한다(아래 isVitalsAsk).
 */
export const PE_START_REPLY = "(진찰을 시작합니다. 활력징후는 지시문에 있습니다. 진찰할 부위와 방법을 말씀하세요.)";

/** 신체진찰이 없는 카드("나쁜 소식 전하기")에서 "진찰"을 입력했을 때의 고정 답. */
export const NO_PE_REPLY = "(이 케이스는 신체진찰 항목이 없습니다. 면담을 이어 가세요.)";

export function peLocalReply(text, pe) {
  if (!pe) return null;
  const t = String(text || "").trim();
  // 진찰 소견이 없는 카드 — "진찰" 신호에만 고정 안내를 하고, 나머지 말은 모델이 환자로 답한다.
  if (pe.noPE) return /^진찰$/.test(t) ? NO_PE_REPLY : null;
  if (/^진찰$/.test(t)) return PE_START_REPLY;
  // 허락을 구한 뒤 같은 말로 진찰을 이어 했으면 뒷부분을 진찰로 본다 (examAfterConsent).
  const rest = examAfterConsent(t);
  if (rest) return peLocalReply(rest, pe);
  if (!t || ASKING.test(t) || CONSENT_ASK.test(t) || EXPLAINING.test(t)) return null;
  const findings = pe.findings || {};
  const clauses = examClauses(t);
  const out = [];
  const seen = new Set();
  let vitalsAsked = false;
  let allSure = clauses.length > 0;
  for (const c of clauses) {
    // 카드에 이름이 따로 있는 칸("체온·저체온 확인")이 먼저다 — 그 다음에 활력징후로 본다.
    const hit = matchFindings(c, findings);
    if (!hit && isVitalsAsk(c)) {
      const v = vitalsReply(pe.vitals);
      if (!v) { allSure = false; break; }
      if (!vitalsAsked) out.push(v);
      vitalsAsked = true;
      continue;
    }
    if (!hit) { allSure = false; break; }
    const fresh = hit.filter((h) => !seen.has(h.key));
    fresh.forEach((h) => seen.add(h.key));
    if (fresh.length) out.push(findingsReply(fresh, pe.vitals));
  }
  if (allSure && out.length && seen.size <= 6) return out.join("\n");
  if (clauses.some(isVitalsAsk)) return null;
  // 진찰 마디가 여럿인데 일부만 맞았으면 모델에 넘긴다 — 문장 전체로 맞추면 맞은 하나만 답하고 나머지가 사라졌다
  // ("안진, 머리 충동 검사, 소뇌 기능, 롬버그 검사를 하겠습니다."에 소뇌기능만, 2026-12-09 3차 점검).
  if (clauses.filter(looksExam).length > 1) return null;
  const hit = matchFindings(t, findings);
  return hit ? findingsReply(hit, pe.vitals) : null;
}

/**
 * 허락을 구한 문장 뒤에 같은 말로 진찰을 이어 했으면 그 뒷부분을, 아니면 "".
 * "가슴 진찰을 하겠습니다. 괜찮으실까요? 양쪽 팔 혈압, 심장과 폐 청진 … 보겠습니다."에 환자가 "네, 괜찮아요"만 하고
 * 소견을 내지 않았다(Gemini 는 끝까지, Workers AI 는 다음 설명 말에 몰아서 — 2026-12-09 3차 점검).
 * 허락 말이 맨 끝에 오면("심장 소리를 들어볼게요. 괜찮으시죠?") 지금처럼 허락만 답한다(2026-12-08 결정).
 */
export function examAfterConsent(text) {
  const t = String(text || "").trim();
  if (!CONSENT_ASK.test(t)) return "";
  const parts = t.split(/(?<=[.?!。？！])\s+/);
  let last = -1;
  parts.forEach((p, i) => { if (CONSENT_ASK.test(p) || /[?？]\s*\)?\s*$/.test(p)) last = i; });
  const rest = parts.slice(last + 1).join(" ").trim();
  if (!rest || CONSENT_ASK.test(rest) || EXPLAINING.test(rest)) return "";
  return examClauses(rest).some(looksExam) ? rest : "";
}

/** 부위 낱말이 없어도 진찰 이름으로 보이는 마디("안진", "롬버그 검사", "소뇌 기능")까지 센다. */
const looksExam = (c) => isExamClause(c) || /(검사|진찰|반사|안진|징후|청진|촉진|타진|시진|기능)/.test(c);

/** 이 마디가 진찰 동작으로 보이는가 — 부위·동작 낱말이 있거나 활력징후를 재는 말. "검사 진행하겠습니다", "수고하셨습니다"는 아니다. */
function isExamClause(c) {
  return conceptGroups(c).length > 0 || new RegExp(VITALS_WORDS.source).test(c);
}

/**
 * 모델에 넘기는 진찰 턴에 붙일 한 줄. 여러 진찰을 한 문장에 묶어 말하면 모델이 앞의 하나만 답하거나
 * (유방 시진·촉진·흉벽 중 시진만), 아까 낸 활력징후를 다시 읽었다(손 떨림·땀·갑상선 촉진에 활력징후만) — 2026-12-03 면담.
 * 학생이 말한 진찰을 마디로 나열하고, 서버가 확실히 맞춘 소견은 그대로 넣게 한다.
 */
export const CONSENT_NOTE =
  "[진찰 안내 — 학생에게 보이지 않음] 학생이 진찰 허락을 구하거나 진찰할 내용을 미리 설명했다. 환자(보호자)로서 짧게 답한다(예: \"네, 괜찮아요.\"). " +
  "아직 진찰 소견 괄호는 쓰지 않는다 — 소견은 학생이 실제로 진찰할 때 쓴다.";
export const CONSENT_THEN_EXAM_NOTE =
  "[진찰 안내 — 학생에게 보이지 않음] 학생이 허락을 구한 뒤 같은 말에서 바로 진찰을 했다. 환자(보호자)로서 짧게 허락하고(예: \"네, 괜찮아요.\") " +
  "이어서 학생이 말한 진찰마다 소견을 괄호 서술로 쓴다.";
export function peTurnNote(text, pe) {
  if (pe && pe.noPE) return "";
  const t = String(text || "").trim();
  if (!t) return "";
  const rest = examAfterConsent(t);
  if (rest) return [CONSENT_THEN_EXAM_NOTE, peTurnNote(rest, pe)].filter(Boolean).join("\n");
  // 허락을 구하는 말에 모델이 소견을 한꺼번에 읊었다("…심장 소리를 들어볼게요. 괜찮으시죠?"에 결막·구강·심음·폐음, 2026-12-08).
  if (CONSENT_ASK.test(t) || ASKING.test(t)) return CONSENT_ASK.test(t) ? CONSENT_NOTE : "";
  // 진찰 뒤 설명·교육·인사에는 진찰 안내를 붙이지 않는다. 붙이면 마디마다 "(…: 특이소견 없음)"을 달았다
  // ("응급 치료를 시작하고 … 입원하셔야 합니다"에 세 줄 모두 특이소견 없음, 2026-12-08 밤 면담 점검).
  if (EXPLAINING.test(t) || isPlanOnlyTurn(t)) return "";
  const clauses = examClauses(t).filter(looksExam);
  const joined = /(?:과|와|및|이랑|랑|하고|이나|거나)\s+\S/.test(t);
  if (!clauses.length || (clauses.length < 2 && !joined)) return "";
  const known = [];
  const seen = new Set();
  for (const c of clauses) {
    const hit = matchFindings(c, (pe && pe.findings) || {});
    if (!hit && isVitalsAsk(c)) {
      const v = vitalsReply(pe && pe.vitals);
      if (v && !known.includes(v)) known.push(v);
      continue;
    }
    for (const h of hit || []) {
      if (!seen.has(h.key)) { seen.add(h.key); known.push(findingsReply([h], pe && pe.vitals)); }
    }
  }
  const list = clauses.length >= 2 ? clauses.map((c) => `「${c}」`).join(" ") : `「${t}」`;
  return (
    `[진찰 안내 — 학생에게 보이지 않음] 학생이 이번에 말한 진찰: ${list}. 말한 진찰(부위·동작)마다 소견을 괄호로 하나씩, 말한 순서대로 빠짐없이 쓴다. ` +
    `한두 개만 답하고 나머지를 빼지 않는다. 활력징후는 학생이 이번에 재겠다고 말하지 않았으면 다시 쓰지 않는다. 소견 목록에 없는 진찰은 "(그 진찰: 특이소견 없음)"으로 쓴다.` +
    // "골반 내진"은 소견 이름이 아니라서 모델이 자궁경부만 답하고 자궁·부속기 압통을 뺐다(2026-12-03 골반염 면담).
    (/내진|골반\s*진찰|양손\s*진찰|쌍합/.test(t) ? " 골반 내진(양손 진찰)에는 자궁 촉진과 부속기(압통·종괴) 소견을 함께 쓴다." : "") +
    (known.length ? ` 이미 확인된 소견(그대로 포함): ${known.join(" ")}` : "")
  );
}

/**
 * 지남력을 묻는 말("오늘이 며칠이에요?", "여기가 어디예요?")에 모델이 날짜를 지어냈다("2024년 5월 21일", 2026-12-03 알코올 면담).
 * 오늘 날짜(한국 시간)를 이번 턴에만 알려 준다. 지남력 소견이 혼동이면 그 소견대로 답하게 한다.
 * "지금 날짜와 여기가 어딘지 말씀해 주시겠어요?"는 이 말에 안 걸려 안내가 안 붙었고, 카드의 지남력 소견이 "모두 정확"인데도
 * 환자가 "오늘 날짜는 잘 모르겠고…"라고 답했다(2026-12-12 최근 카드 면담 검수, 알코올 사용장애). 날짜·"어딘지"도 잡고,
 * 카드에 지남력 소견이 있으면 그 소견을 그대로 붙인다(진찰 단계가 아니어도).
 */
const ORIENTATION_Q = /며칠|몇\s*월|몇\s*년|몇\s*년도|무슨\s*요일|날짜|요일이|(?:여기|이곳|지금\s*계신\s*곳)(?:가|이|는)?\s*어디|어딘지|어디인지|어디에\s*계|계절|지남력/;
export function orientationNote(text, now = Date.now(), findings = null) {
  if (!ORIENTATION_Q.test(String(text || ""))) return "";
  const d = new Date(now + 9 * 3600 * 1000);
  const day = "일월화수목금토"[d.getUTCDay()];
  // "인지 — 시간 지남력"·"인지 — 장소 지남력"처럼 나뉜 카드도 있어 지남력 칸을 모두 붙인다.
  const found = Object.keys(findings || {}).filter((k) => /지남력/.test(k)).map((k) => `${k}: ${findings[k]}`);
  const card = found.length ? ` 이 환자의 지남력 소견 — ${found.join(" / ")}. 이 소견과 다르게 답하지 않는다(정확하면 날짜·장소를 머뭇거리지 않고 맞게 말한다).` : "";
  return `[참고 — 학생에게 보이지 않음] 오늘은 ${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${day}요일이고, 여기는 병원 진료실이다. 날짜·장소를 지어내지 않는다. 지남력 소견이 정확하면 이대로 답하고, 소견에 혼동이 적혀 있으면 그 소견대로 답한다.${card}`;
}
