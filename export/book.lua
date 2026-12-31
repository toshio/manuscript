-- 原稿を本の形に整える pandoc のフィルター。
-- 各ファイルの先頭には、アプリが次の印を付けている（src/server/export.ts）:
--   <!--manuscript id=030100 level=2 number=3.1-->
-- * 見出しを、章・節・項の階層に合わせて下げ、番号を付ける
-- * ルビなどの HTML を、出力の形式に合わせて変える
-- * 日本語の途中の改行で空白が入らないようにする

local latex = FORMAT:match 'latex' ~= nil
local stringify = pandoc.utils.stringify

-- ---- 文字 ----

local function is_wide(cp)
  return cp and (cp >= 0x2E80 and cp <= 0xA4CF or cp >= 0xF900 and cp <= 0xFAFF or cp >= 0xFE30 and cp <= 0xFE4F
    or cp >= 0xFF00 and cp <= 0xFFEF or cp >= 0x20000 and cp <= 0x3FFFF)
end

local function edge(inline, last)
  -- 変換済みのルビなど。日本語とみなす
  if not inline or inline.t == 'RawInline' then return inline and 0x3042 end
  local s = stringify(inline)
  if s == '' then return nil end
  return last and utf8.codepoint(s, utf8.offset(s, -1)) or utf8.codepoint(s, 1)
end

local function width(s)
  local n = 0
  for _, cp in utf8.codes(s) do n = n + (is_wide(cp) and 2 or 1) end
  return n
end

-- ---- HTML のタグ ----

local function tag_of(el)
  if el.t ~= 'RawInline' or not el.format:match 'html' then return nil end
  return (el.text:lower():gsub('%s', ''))
end

-- start の次から、close（閉じるタグ）までを集める。なければ nil
local function take(list, start, close)
  local out = pandoc.List()
  for i = start + 1, #list do
    if tag_of(list[i]) == close then return out, i end
    out:insert(list[i])
  end
end

local convert

-- <ruby>親<rt>読み</rt></ruby> の中身。（親, 読み）の組にする
local function ruby_pairs(list)
  local groups, base, i = pandoc.List(), pandoc.List(), 1
  while i <= #list do
    local tag = tag_of(list[i])
    if tag == '<rt>' or tag == '<rp>' then
      local inner, stop = take(list, i, tag:gsub('<', '</'))
      if not inner then return nil end
      if tag == '<rt>' then
        groups:insert { base = base, reading = stringify(convert(inner)) }
        base = pandoc.List()
      end
      i = stop
    else
      base:insert(list[i])
    end
    i = i + 1
  end
  if #base > 0 then groups:insert { base = base, reading = '' } end
  return groups
end

local function escape_tex(s)
  return (pandoc.write(pandoc.Pandoc { pandoc.Plain { pandoc.Str(s) } }, 'latex'):gsub('%s+$', ''))
end

local function make_ruby(list)
  local groups = ruby_pairs(list)
  if not groups then return nil end
  local out = pandoc.List()
  for _, g in ipairs(groups) do
    -- 親だけに付けた下線は、LaTeX ではルビ全体の外側に付ける
    local underlined = tag_of(g.base[1] or pandoc.Str '') == '<u>' and tag_of(g.base[#g.base]) == '</u>'
    local base = convert(g.base)
    if g.reading == '' then
      out:extend(base)
    elseif latex then
      if underlined and #base == 1 then base = base[1].content end
      local r = pandoc.List { pandoc.RawInline('latex', '\\ruby{') }
      r:extend(base)
      r:insert(pandoc.RawInline('latex', '}{' .. escape_tex(g.reading) .. '}'))
      if underlined then out:insert(pandoc.Underline(r)) else out:extend(r) end
    else
      out:insert(pandoc.RawInline('html', '<ruby>'))
      out:extend(base)
      out:insert(pandoc.RawInline('html', '<rt>'))
      out:insert(pandoc.Str(g.reading))
      out:insert(pandoc.RawInline('html', '</rt></ruby>'))
    end
  end
  return out
end

convert = function(list)
  local out, i = pandoc.List(), 1
  while i <= #list do
    local el, tag = list[i], tag_of(list[i])
    if not tag then
      out:insert(el)
    elseif tag:match '^<!%-%-' then
      -- コメントは出さない
    elseif tag == '<br>' or tag == '<br/>' then
      out:insert(pandoc.LineBreak())
    else
      local inner, stop, made
      if tag == '<ruby>' or tag == '<u>' then inner, stop = take(list, i, tag:gsub('<', '</')) end
      if inner then
        made = tag == '<u>' and pandoc.List { pandoc.Underline(convert(inner)) } or make_ruby(inner)
      end
      if made then
        out:extend(made)
        i = stop
      else
        -- 使えないタグは、画面のプレビューと同じく文字として出す
        out:insert(pandoc.Str(el.text))
      end
    end
    i = i + 1
  end
  return out
end

-- 見出しは目次やしおりにも出るので、ルビの読みを外す
local function plain_heading(list)
  local out, i = pandoc.List(), 1
  while i <= #list do
    local tag = tag_of(list[i])
    if tag == '<rt>' or tag == '<rp>' then
      local inner, stop = take(list, i, tag:gsub('<', '</'))
      if inner then i = stop end
    elseif tag ~= '<ruby>' and tag ~= '</ruby>' then
      out:insert(list[i])
    end
    i = i + 1
  end
  return out
end

local function join_lines(list)
  local out = pandoc.List()
  for i, el in ipairs(list) do
    if not (el.t == 'SoftBreak' and is_wide(edge(list[i - 1], true)) and is_wide(edge(list[i + 1], false))) then out:insert(el) end
  end
  return out
end

-- <br> だけの行などは、段落でなく HTML のブロックになる
local function raw_block(el)
  if not el.format:match 'html' then return nil end
  local list, pos = pandoc.List(), 1
  local text = el.text:gsub('<!%-%-.-%-%->', ''):gsub('%s+$', '')
  if text == '' then return {} end
  while pos <= #text do
    local s, e = text:find('<[^<>]+>', pos)
    local before = text:sub(pos, (s or #text + 1) - 1)
    if before ~= '' then list:extend(pandoc.Inlines(before)) end
    if not s then break end
    list:insert(pandoc.RawInline('html', text:sub(s, e)))
    pos = e + 1
  end
  return pandoc.Para(list)
end

-- ---- 見出しと、ファイルの印 ----

-- pandoc の版によっては、ファイルごとの中身が Div で包まれている（--file-scope）。包みを外して 1 列にする
local function unwrap(blocks, out)
  for _, el in ipairs(blocks) do
    if el.t == 'Div' then unwrap(el.content, out) else out:insert(el) end
  end
  return out
end

local function arrange(doc)
  local ids, blocks = {}, pandoc.List()
  local file, n
  for _, el in ipairs(unwrap(doc.blocks, pandoc.List())) do
    local id, level, number
    if el.t == 'RawBlock' then id, level, number = el.text:match '^<!%-%-manuscript id=(%S+) level=(%d) number=(%S-)%-%->' end
    if id then
      file, n = { id = id, level = tonumber(level), number = number }, 0
    else
      if el.t == 'Header' and file then
        n = n + 1
        local old = el.identifier
        el.content = plain_heading(el.content)
        if n == 1 then
          el.level = file.level
          el.identifier = 's' .. file.id
          if file.number ~= '-' then el.content = pandoc.Inlines { pandoc.Str(file.number .. '　') } .. el.content end
        else
          -- 題名は必ず # なので、中の見出しは ## が 1 つ下になる
          el.level = math.min(6, math.max(file.level + 1, file.level + el.level - 1))
          el.identifier = 's' .. file.id .. '-' .. n
        end
        if old ~= '' and not ids[old] then ids[old] = el.identifier end
      end
      blocks:insert(el)
    end
  end
  -- 印が見つからないまま、番号のない本を作らない
  if not file then error('book.lua: no manuscript markers were found') end
  doc.blocks = blocks
  return doc:walk {
    Link = function(el)
      local id = el.target:match '^book:(%d+)'
      if id then el.target = '#s' .. id
      elseif el.target:sub(1, 1) == '#' then
        local new = ids[el.target:sub(2)]
        if not new then return el.content end
        el.target = '#' .. new
      -- 本の中のファイルなど、読む人が開けないリンクは文字だけにする
      elseif not el.target:match '^https?:' and not el.target:match '^mailto:' then return el.content end
      return el
    end,
  }
end

-- ---- 段落、画像、コード、表 ----

-- PDF の段落は自動で字下げするので、原稿の段落の頭に入れた全角空白は除く
local function paragraph(el)
  local first = el.content[1]
  if latex and first and first.t == 'Str' then
    first.text = first.text:gsub('^　+', '')
    el.content[1] = first
    return el
  end
end

local function image(el)
  if not el.src:match '^img/%d+%.' and not el.src:match '^img/%d+$' then
    local alt = stringify(el.caption)
    return pandoc.Str('［画像: ' .. (alt ~= '' and alt or el.src) .. '］')
  end
  if el.src:match '%.gif$' or el.src:match '%.webp$' or el.src:match '%.avif$' then el.src = el.src .. '.png' end
  if latex and el.src:match '%.svg$' then el.src = el.src .. '.pdf' end
  -- 右の幅などの title は使わない
  el.title = ''
  return el
end

local function code_block(el)
  -- 言語のないコードも、長い行を折り返す環境（Highlighting）で出す
  if latex and #el.classes == 0 then
    el.classes = { 'default' }
    return el
  end
end

-- 幅の決まっていない表は、LaTeX では折り返されずにはみ出す。長い表だけ、中身に合わせて幅を決める
local function table_widths(el)
  if not latex then return nil end
  local widths, total = {}, 0
  local function see(rows)
    for _, row in ipairs(rows) do
      for i, cell in ipairs(row.cells) do widths[i] = math.max(widths[i] or 4, width(stringify(cell.contents))) end
    end
  end
  see(el.head.rows)
  for _, body in ipairs(el.bodies) do see(body.body) end
  for _, w in ipairs(widths) do total = total + w end
  if total <= 50 then return nil end
  local capped = 0
  for i, w in ipairs(widths) do
    widths[i] = math.max(8, math.min(w, 60))
    capped = capped + widths[i]
  end
  for i, spec in ipairs(el.colspecs) do el.colspecs[i] = { spec[1], (widths[i] or 8) / capped } end
  return el
end

-- ---- 見出しのリンクの目印（LaTeX） ----

local COMMANDS = { 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph' }

local function to_tex(content)
  return (pandoc.write(pandoc.Pandoc { pandoc.Plain(content) }, 'latex', { wrap_text = 'none' }):gsub('%s+$', ''))
end

-- 番号のない見出しには jlreq がリンクの目印を置かず、目次やしおりが違うページに飛ぶ。
-- 目印を題名の中に置き（\bookanchor）、目次・しおり・\label の行き先もそれにする（\booktarget）。どちらも header.tex で決める
local function latex_heading(el)
  -- 引用の中の見出しなど、章構成に入らないものは pandoc に任せる
  if not latex or not el.identifier:match '^s%d+' then return nil end
  local content = el.content:walk { Underline = function(x) return x.content end, Strikeout = function(x) return x.content end }
  local short = content:walk { Note = function() return {} end, Link = function(x) return x.content end }
  local plain = escape_tex(stringify(short))
  return pandoc.RawBlock('latex', string.format('\\booktarget{%s}\\%s[{\\texorpdfstring{%s}{%s}}]{\\bookanchor{%s}%s}\\label{%s}',
    el.identifier, COMMANDS[el.level], to_tex(short), plain, el.identifier, to_tex(content), el.identifier))
end

return {
  { RawBlock = function(el) if not el.text:match '^<!%-%-manuscript ' then return raw_block(el) end end },
  { Pandoc = arrange },
  { Inlines = convert },
  { Inlines = join_lines, Para = paragraph, Image = image, CodeBlock = code_block, Table = table_widths },
  { Header = latex_heading },
}
