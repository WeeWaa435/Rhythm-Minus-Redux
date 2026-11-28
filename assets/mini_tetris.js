// Tiny self-contained Tetris for the chart scan/publish wait screen.
// Optional: the page calls begin(buttonId) while an upload is running and
// end() when it finishes. Opening the game is always the user's choice.
(function () {
  'use strict';

  var COLS = 10;
  var ROWS = 16;
  var CELL = 14;
  var NEXT_SIZE = 64;

  var SHAPES = {
    I: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
    O: [[1, 1], [1, 1]],
    T: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
    S: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
    Z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]],
    J: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
    L: [[0, 0, 1], [1, 1, 1], [0, 0, 0]]
  };

  var COLORS = {
    I: '#00f3ff',
    O: '#fffb00',
    T: '#a100ff',
    S: '#39ff14',
    Z: '#ff0077',
    J: '#4d7cff',
    L: '#ff9f1c'
  };

  var state = null;

  function makeBoard() {
    var board = [];
    for (var y = 0; y < ROWS; y++) {
      var row = [];
      for (var x = 0; x < COLS; x++) row.push(null);
      board.push(row);
    }
    return board;
  }

  function cloneMatrix(matrix) {
    return matrix.map(function (row) { return row.slice(); });
  }

  function createBag() {
    var bag = [];
    return function nextType() {
      if (!bag.length) {
        bag = Object.keys(SHAPES);
        for (var i = bag.length - 1; i > 0; i--) {
          var j = Math.floor(Math.random() * (i + 1));
          var tmp = bag[i];
          bag[i] = bag[j];
          bag[j] = tmp;
        }
      }
      return bag.pop();
    };
  }

  function createPiece(type) {
    var matrix = cloneMatrix(SHAPES[type]);
    return {
      type: type,
      matrix: matrix,
      x: Math.floor((COLS - matrix[0].length) / 2),
      y: 0
    };
  }

  function rotateMatrix(matrix, clockwise) {
    var size = matrix.length;
    var result = [];
    for (var y = 0; y < size; y++) {
      var row = [];
      for (var x = 0; x < size; x++) row.push(0);
      result.push(row);
    }
    for (var ry = 0; ry < size; ry++) {
      for (var rx = 0; rx < size; rx++) {
        if (clockwise) result[rx][size - 1 - ry] = matrix[ry][rx];
        else result[size - 1 - rx][ry] = matrix[ry][rx];
      }
    }
    return result;
  }

  function collides(board, piece, dx, dy, matrix) {
    var shape = matrix || piece.matrix;
    for (var y = 0; y < shape.length; y++) {
      for (var x = 0; x < shape[y].length; x++) {
        if (!shape[y][x]) continue;
        var nx = piece.x + x + (dx || 0);
        var ny = piece.y + y + (dy || 0);
        if (nx < 0 || nx >= COLS || ny >= ROWS) return true;
        if (ny >= 0 && board[ny][nx]) return true;
      }
    }
    return false;
  }

  function createPanel() {
    var panel = document.createElement('div');
    panel.className = 'mini-tetris-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Mini Tetris');
    panel.innerHTML =
      '<div class="mini-tetris-header">' +
        '<span class="mini-tetris-title">Mini Tetris</span>' +
        '<button type="button" class="mini-tetris-close" data-close aria-label="Close mini Tetris">&times;</button>' +
      '</div>' +
      '<div class="mini-tetris-body">' +
        '<canvas class="mini-tetris-board" data-board width="140" height="224"></canvas>' +
        '<div class="mini-tetris-side">' +
          '<span class="mini-tetris-side-label">Next</span>' +
          '<canvas class="mini-tetris-next" data-next width="64" height="64"></canvas>' +
          '<span class="mini-tetris-side-label">Score</span>' +
          '<span class="mini-tetris-stat" data-score>0</span>' +
          '<span class="mini-tetris-side-label">Lines</span>' +
          '<span class="mini-tetris-stat" data-lines>0</span>' +
          '<span class="mini-tetris-over" data-over></span>' +
        '</div>' +
      '</div>' +
      '<div class="mini-tetris-actions">' +
        '<button type="button" class="mini-tetris-btn" data-restart>Restart</button>' +
      '</div>' +
      '<div class="mini-tetris-controls">' +
        '&larr; &rarr; move &nbsp;&middot;&nbsp; &uarr; rotate &nbsp;&middot;&nbsp; &darr; soft drop<br>' +
        'Space hard drop &nbsp;&middot;&nbsp; R restart' +
      '</div>';
    return panel;
  }

  function drawBlock(ctx, px, py, color, size) {
    ctx.fillStyle = color;
    ctx.fillRect(px + 1, py + 1, size - 2, size - 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.30)';
    ctx.strokeRect(px + 1.5, py + 1.5, size - 3, size - 3);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(px + 3, py + 3, Math.max(2, size - 8), 2);
  }

  function draw() {
    if (!state || !state.open) return;

    var ctx = state.boardCanvas.getContext('2d');
    ctx.fillStyle = '#05020b';
    ctx.fillRect(0, 0, state.boardCanvas.width, state.boardCanvas.height);
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    for (var gx = 1; gx < COLS; gx++) {
      ctx.beginPath();
      ctx.moveTo(gx * CELL + 0.5, 0);
      ctx.lineTo(gx * CELL + 0.5, ROWS * CELL);
      ctx.stroke();
    }
    for (var gy = 1; gy < ROWS; gy++) {
      ctx.beginPath();
      ctx.moveTo(0, gy * CELL + 0.5);
      ctx.lineTo(COLS * CELL, gy * CELL + 0.5);
      ctx.stroke();
    }

    var y, x;
    for (y = 0; y < ROWS; y++) {
      for (x = 0; x < COLS; x++) {
        if (state.board[y][x]) {
          drawBlock(ctx, x * CELL, y * CELL, COLORS[state.board[y][x]] || '#fff', CELL);
        }
      }
    }

    if (state.piece && !state.over) {
      var matrix = state.piece.matrix;
      for (y = 0; y < matrix.length; y++) {
        for (x = 0; x < matrix[y].length; x++) {
          if (!matrix[y][x]) continue;
          var py = state.piece.y + y;
          if (py < 0) continue;
          drawBlock(ctx, (state.piece.x + x) * CELL, py * CELL, COLORS[state.piece.type], CELL);
        }
      }
    }

    var nextCtx = state.nextCanvas.getContext('2d');
    nextCtx.fillStyle = '#05020b';
    nextCtx.fillRect(0, 0, NEXT_SIZE, NEXT_SIZE);
    var nextMatrix = SHAPES[state.nextType];
    var minX = nextMatrix[0].length;
    var maxX = 0;
    var minY = nextMatrix.length;
    var maxY = 0;
    for (y = 0; y < nextMatrix.length; y++) {
      for (x = 0; x < nextMatrix[y].length; x++) {
        if (!nextMatrix[y][x]) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    var offsetX = Math.floor((NEXT_SIZE - (maxX - minX + 1) * CELL) / 2) - minX * CELL;
    var offsetY = Math.floor((NEXT_SIZE - (maxY - minY + 1) * CELL) / 2) - minY * CELL;
    for (y = 0; y < nextMatrix.length; y++) {
      for (x = 0; x < nextMatrix[y].length; x++) {
        if (nextMatrix[y][x]) {
          drawBlock(nextCtx, offsetX + x * CELL, offsetY + y * CELL, COLORS[state.nextType], CELL);
        }
      }
    }

    state.scoreEl.textContent = String(state.score);
    state.linesEl.textContent = String(state.lines);
  }

  function dropInterval() {
    return Math.max(90, 700 - (state.level - 1) * 55);
  }

  function clearLines() {
    var cleared = 0;
    for (var y = ROWS - 1; y >= 0; y--) {
      var full = true;
      for (var x = 0; x < COLS; x++) {
        if (!state.board[y][x]) { full = false; break; }
      }
      if (!full) continue;
      state.board.splice(y, 1);
      var emptyRow = [];
      for (var i = 0; i < COLS; i++) emptyRow.push(null);
      state.board.unshift(emptyRow);
      cleared++;
      y++;
    }
    if (!cleared) return;
    state.score += [0, 100, 300, 500, 800][cleared] * state.level;
    state.lines += cleared;
    state.level = Math.floor(state.lines / 10) + 1;
  }

  function spawnNext() {
    state.piece = createPiece(state.nextType);
    state.nextType = state.bag();
    if (collides(state.board, state.piece, 0, 0)) {
      state.over = true;
      state.overEl.textContent = 'GAME OVER — press Restart';
    }
  }

  function lockPiece() {
    var matrix = state.piece.matrix;
    for (var y = 0; y < matrix.length; y++) {
      for (var x = 0; x < matrix[y].length; x++) {
        if (!matrix[y][x]) continue;
        var py = state.piece.y + y;
        if (py >= 0) state.board[py][state.piece.x + x] = state.piece.type;
      }
    }
    clearLines();
    spawnNext();
  }

  function stepDown() {
    if (state.over) return;
    if (!collides(state.board, state.piece, 0, 1)) state.piece.y++;
    else lockPiece();
  }

  function hardDrop() {
    if (state.over) return;
    var dropped = 0;
    while (!collides(state.board, state.piece, 0, 1)) {
      state.piece.y++;
      dropped++;
    }
    state.score += dropped * 2;
    lockPiece();
  }

  function rotate(direction) {
    if (state.over) return;
    var rotated = rotateMatrix(state.piece.matrix, direction > 0);
    var kicks = [0, -1, 1, -2, 2];
    for (var i = 0; i < kicks.length; i++) {
      if (!collides(state.board, state.piece, kicks[i], 0, rotated)) {
        state.piece.matrix = rotated;
        state.piece.x += kicks[i];
        return;
      }
    }
  }

  function tick(now) {
    if (!state || !state.open) return;
    state.raf = 0;
    if (state.over) return;
    if (now - state.lastTime >= dropInterval()) {
      stepDown();
      state.lastTime = now;
    }
    draw();
    if (!state.over) state.raf = requestAnimationFrame(tick);
  }

  function resetGame() {
    if (!state || !state.open) return;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.board = makeBoard();
    state.bag = createBag();
    state.score = 0;
    state.lines = 0;
    state.level = 1;
    state.over = false;
    state.overEl.textContent = '';
    state.nextType = state.bag();
    state.piece = createPiece(state.bag());
    state.lastTime = performance.now();
    draw();
    state.raf = requestAnimationFrame(tick);
  }

  function onKeyDown(e) {
    if (!state || !state.open) return;
    var key = e.key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowDown' &&
        key !== 'ArrowUp' && key !== ' ' && key.toLowerCase() !== 'x' &&
        key.toLowerCase() !== 'r') return;

    e.preventDefault();
    if (key.toLowerCase() === 'r') { resetGame(); return; }
    if (state.over) return;

    if (key === 'ArrowLeft') {
      if (!collides(state.board, state.piece, -1, 0)) state.piece.x--;
    } else if (key === 'ArrowRight') {
      if (!collides(state.board, state.piece, 1, 0)) state.piece.x++;
    } else if (key === 'ArrowDown') {
      if (!collides(state.board, state.piece, 0, 1)) {
        state.piece.y++;
        state.score += 1;
      }
    } else if (key === 'ArrowUp' || key.toLowerCase() === 'x') {
      rotate(1);
    } else if (key === ' ') {
      hardDrop();
    }
    draw();
  }

  function openGame() {
    if (!state || state.open) return;
    state.open = true;
    state.panel = createPanel();
    document.body.appendChild(state.panel);

    state.boardCanvas = state.panel.querySelector('[data-board]');
    state.nextCanvas = state.panel.querySelector('[data-next]');
    state.scoreEl = state.panel.querySelector('[data-score]');
    state.linesEl = state.panel.querySelector('[data-lines]');
    state.overEl = state.panel.querySelector('[data-over]');

    state.panel.querySelector('[data-close]').addEventListener('click', closeGame);
    state.panel.querySelector('[data-restart]').addEventListener('click', resetGame);
    state.keyHandler = onKeyDown;
    window.addEventListener('keydown', state.keyHandler);
    state.button.setAttribute('aria-expanded', 'true');
    resetGame();
  }

  function closeGame() {
    if (!state || !state.open) return;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    window.removeEventListener('keydown', state.keyHandler);
    state.keyHandler = null;
    if (state.panel && state.panel.parentNode) state.panel.parentNode.removeChild(state.panel);
    state.panel = null;
    state.open = false;
    if (state.button) state.button.setAttribute('aria-expanded', 'false');
  }

  function begin(buttonId) {
    end();
    var button = document.getElementById(buttonId);
    if (!button) return;
    state = { button: button };
    button.classList.add('visible');
    button.setAttribute('aria-expanded', 'false');
    state.buttonHandler = function () {
      if (!state) return;
      if (state.open) closeGame();
      else openGame();
    };
    button.addEventListener('click', state.buttonHandler);
  }

  function end() {
    if (!state) return;
    closeGame();
    state.button.classList.remove('visible');
    state.button.setAttribute('aria-expanded', 'false');
    state.button.removeEventListener('click', state.buttonHandler);
    state = null;
  }

  window.RhythmMiniTetris = {
    begin: begin,
    end: end,
    isOpen: function () { return !!(state && state.open); },
    restart: function () { if (state && state.open) resetGame(); }
  };

  window.addEventListener('pagehide', end);
})();
