# 소개 사이트

https://brillianttigercorp.com/ai-coworker-without-me/ (한국어)와 `/en/`(영어)의 소스와 만든 결과다.
이 브랜치(`gh-pages`)에 push하면 GitHub Pages가 그대로 올린다. 제품의 코드는 `main`에 있다.

## 고치는 법

1. `bun install` (처음 한 번. 글꼴 패키지를 받는다)
2. `src/`를 고친다.
   - 문구: `src/i18n/ko.ts`, `src/i18n/en.ts` (두 파일의 모양이 같아야 한다)
   - 페이지 틀: `src/page.ts`
   - 스타일: `src/app.css`
   - 단추, 탭, 복사, 데모 프레임, 통계 이벤트: `src/app.ts`
   - 3D 무대: `src/stage/` (`scenes.ts`가 장면의 대본이다)
   - 판 번호, GA 측정 ID, 설치 명령: `src/config.ts`
3. `bun build.ts`
4. 로컬에서 본다: `python3 -m http.server 8787` 뒤 http://127.0.0.1:8787/
5. 소스와 나온 파일(`index.html`, `en/index.html`, `assets/app-*`, `assets/stage-*`, `demo/embed.html`)을 함께 커밋한다.

## 데모

`demo/index.html`은 제품 저장소(`main`)에서 만든다. 대화 화면이나 꾸민 대화를 고쳤으면:

```
bun scripts/demo-static.ts <이 폴더>/demo/index.html    # main 쪽에서
bun build.ts                                            # 이 폴더에서. demo/embed.html(어두운 사본)을 다시 만든다
```

## 방문 통계

`src/config.ts`의 `gaId`에 GA4 측정 ID(`G-…`)를 넣고 다시 만들면 붙는다. 비어 있으면 통계 코드도, 그것을 알리는 문구(FAQ 마지막 항목, 바닥글)도 나오지 않는다.
광고 신호는 끄고, 브라우저가 추적 거부(GPC, Do Not Track)를 알리면 불러오지 않는다. 데모(`demo/`)에는 붙이지 않는다.

## 글꼴

Pretendard Variable(SIL OFL 1.1, `assets/fonts/LICENSE.txt`)을 조각 글꼴로 직접 둔다. `bun build.ts --fonts`가 `node_modules`에서 복사한다.
빌드는 페이지에 실제로 나오는 글자가 든 조각만 선언한다. 그래서 문구를 고쳤으면 꼭 다시 만든다.

## 공유 그림

`assets/og.png`(한국어)와 `assets/og-en.png`(영어)는 1200×630이다. 사이트의 진짜 무대를 찍어 만든다.
