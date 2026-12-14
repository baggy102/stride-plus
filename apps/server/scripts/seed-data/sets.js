// 코스 묶음(set) → 파일 경로. 묶음 없음 = 1차(courses.json·routes.json), --set=gg2 = courses-gg2.json·routes-gg2.json.
// 이름은 영문 소문자·숫자·- 32자까지(경로에 그대로 들어가니 / . 같은 문자를 받지 않는다)
'use strict';

const path = require('node:path');

const SET_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SET_ERROR = '--set 이름은 영문 소문자·숫자·- 32자까지';

function setPaths(set, dir = __dirname) {
  if (set === undefined || set === null) {
    return { coursesPath: path.join(dir, 'courses.json'), routesPath: path.join(dir, 'routes.json') };
  }
  if (typeof set !== 'string' || !SET_PATTERN.test(set)) throw new Error(SET_ERROR);
  return { coursesPath: path.join(dir, `courses-${set}.json`), routesPath: path.join(dir, `routes-${set}.json`) };
}

module.exports = { SET_PATTERN, SET_ERROR, setPaths };
