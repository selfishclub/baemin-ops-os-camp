// 사진 없는 매입 영수증 찾기 (2026-12-06 사장님: "영수증 내역은 들어가 있는데 사진은 첨부가 안된 거 같은데?")
//
// 12/3 마감 때 Claude가 바탕화면 영수증 사진 4장을 읽어 숫자만 넣고 사진은 붙이지 않았다.
// 「텍스트로 붙여넣기」·영수증 정리 엑셀처럼 글자로 넣는 길은 사진을 받지 않는다. 장부도 📷 표시만 빠질 뿐
// 아무 말을 하지 않아서, 넣은 사람도 사장님도 몰랐다. 그래서 사진 없는 영수증을 목록 위에 모아 보여 준다.
// 쿠팡 온라인 주문처럼 종이 영수증이 없는 건 「사진 없이 둠」(noPhoto)으로 빼 둔다.
import type { Purchase } from "./purchases";

export function missingPhotos(purchases: Purchase[], photoCounts: Record<string, number>): Purchase[] {
  return purchases.filter((p) => !p.noPhoto && !(photoCounts[p.id] > 0));
}
