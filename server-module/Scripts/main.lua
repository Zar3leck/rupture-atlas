-- Rupture Atlas, server module (can be turned off in the interface). It runs inside the dedicated server through UE4SS and uses only functions the
-- game already has. Nothing is installed on the computers of the players.
-- It reads its settings from config.txt beside it, written by the supervisor: one "key=value" a line, never code. A change is taken
-- into account within a few seconds, without a restart. Without that file, it does nothing.
local HERE = debug.getinfo(1, "S").source:match("^@(.*[/\\])") or ""
local CONFIG, LOG = HERE .. "..\\config.txt", HERE .. "..\\module.log"
local function log(text)
  local f = io.open(LOG, "a"); if not f then return end
  f:write(os.date("!%Y-%m-%dT%H:%M:%SZ") .. " " .. text .. "\n"); f:close()
end

-- Settings --------------------------------------------------------------------------------------------------------------------------
local config, raw = {}, nil
local function readConfig()
  local f = io.open(CONFIG, "r"); local text = f and f:read("a") or ""; if f then f:close() end
  if text == raw then return false end
  raw, config = text, {}
  for line in text:gmatch("[^\r\n]+") do local k, v = line:match("^([%w%.]+)=(.*)$"); if k then config[k] = v end end
  return true
end
local function steps(kind) local out = {}; for k in pairs(config) do local m = k:match("^" .. kind .. "%.(%d+)$"); if m then out[#out + 1] = tonumber(m) end end; return out end

local function valid(o) return o ~= nil and o:IsValid() end
local function state() local gs = FindFirstOf("CrGameStateBase"); return valid(gs) and gs or nil end

-- A message of the server in the chat of the game, signed and coloured ------------------------------------------------------------------
-- The game of a player refuses an author without a network identity: the author is an inactive player state, in no list of players, with
-- the empty Steam account (nobody). It borrows the PlayerId of a player who is there, and is made again when that player leaves.
-- One author for each name, the oldest one leaving when there are too many.
local COLORS = { violet = "Player_0", orange = "Player_1", green = "Player_2", cyan = "Player_3" }
local authors, MAX_AUTHORS = {}, 8
local function authorOf(gs, name)
  for i, x in ipairs(authors) do
    if x.name == name then
      if valid(x.actor) then
        for k = 1, #gs.PlayerArray do if gs.PlayerArray[k].PlayerId == x.actor.PlayerId then return x.actor, false end end
        x.actor:K2_DestroyActor()
      end
      table.remove(authors, i); break
    end
  end
  if #authors >= MAX_AUTHORS then local x = table.remove(authors, 1); if valid(x.actor) then x.actor:K2_DestroyActor() end end
  local statics, real = StaticFindObject("/Script/Engine.Default__GameplayStatics"), gs.PlayerArray[1]
  local at = { Rotation = { X = 0, Y = 0, Z = 0, W = 1 }, Translation = { X = 0, Y = 0, Z = 0 }, Scale3D = { X = 1, Y = 1, Z = 1 } }
  local a = statics:BeginDeferredActorSpawnFromClass(gs, real:GetClass(), at, 1, nil, 0)
  a.bIsInactive = true; a.PlayerId = real.PlayerId
  StaticFindObject("/Script/Engine.Default__KismetSystemLibrary"):SetStringPropertyByName(a, FName("PlayerNamePrivate"), name)
  local p = a:Reflection():GetProperty("UniqueID"); p:ImportText("Steam:76561197960265728", p:ContainerPtrToValuePtr(a), 0, a)
  statics:FinishSpawningActor(a, at, 0)
  authors[#authors + 1] = { name = name, actor = a }; return a, true
end
local function say(gs, text, color, name)
  if #gs.PlayerArray == 0 then return end
  local a, new = authorOf(gs, name or config.signature or "Rupture Atlas")
  text = text:gsub("[<>]", "")
  if COLORS[color] then text = "</><" .. COLORS[color] .. ">" .. text .. "</><Default>" end
  local function send() if valid(a) and valid(gs) then gs:MulticastClientChatCommit(a, text) end end
  if new then ExecuteWithDelay(2500, function() ExecuteInGameThread(send) end) else send() end -- the players receive the author first
end

-- Announcements: N minutes before the warning of the next wave, or before a restart --------------------------------------------------------
-- A message received while the game of a player is loading stays on their screen for ever: it waits until everyone has been there for
-- READY seconds, and leaves anyway after its own limit, as the others need it.
local READY, LATE, WARNING = 60, 30, 120 -- WARNING: the warning of a fire wave begins 120 s before its arrival
local sent, queue, since = {}, {}, {}
local function due(kind, key, left)
  if sent[kind .. ":key"] ~= key then
    for k in pairs(sent) do if k:sub(1, #kind + 1) == kind .. ":" then sent[k] = nil end end
    sent[kind .. ":key"] = key
  end
  for _, m in ipairs(steps(kind)) do
    local id = kind .. ":" .. m
    if not sent[id] and left > 0 and left <= m * 60 and left > m * 60 - LATE then
      sent[id] = true
      queue[#queue + 1] = { text = config[kind .. "." .. m], color = config[kind .. ".color"], at = os.time(), limit = m == 1 and 25 or 60 }
    end
  end
end
local function ready(gs)
  local now, here, ok = os.time(), {}, true
  for i = 1, #gs.PlayerArray do local id = gs.PlayerArray[i].PlayerId; here[id] = since[id] or now; if now - here[id] < READY then ok = false end end
  since = here; return ok
end
local function announce(gs)
  local all = ready(gs)
  if #gs.PlayerArray == 0 then queue = {}; return end
  local t = FindFirstOf("CrWaveTimerActor")
  if valid(t) and t.NextPhase == 0 and not t.bPause then
    due("wave", string.format("%.0f", t.NextTime), t.NextTime - WARNING - StaticFindObject("/Script/Engine.Default__GameplayStatics"):GetTimeSeconds(gs))
  end
  local at = tonumber(config["restart.at"]); if at then due("restart", config["restart.at"], at - os.time()) end
  while queue[1] and (all or os.time() - queue[1].at >= queue[1].limit) do local m = table.remove(queue, 1); say(gs, m.text, m.color) end
end

-- The chat, both ways -----------------------------------------------------------------------------------------------------------------------
-- What the players write is kept for the interface during this run of the game, in chat.txt. The text received is only read: changing it
-- makes the server crash. What is written in the interface comes as say-1.txt, say-2.txt… : a name, then a text. Nothing of it is run.
local CHAT, heard, nextSay, LONGEST = HERE .. "..\\chat.txt", false, 1, 1000000
local function keep(name, text)
  local function flat(s) return (s:gsub("%c", " ")) end
  local f = io.open(CHAT, "a"); if not f then return end
  if f:seek("end") > LONGEST then f:close(); f = io.open(CHAT, "w"); if not f then return end end
  f:write(os.time() .. "\t" .. flat(name) .. "\t" .. flat(text) .. "\n"); f:close()
end

-- Commands: a message that begins with "/" is not sent to the players. The text is left alone; only while the game handles it, the call
-- that shows it to everybody is marked as cosmetic (0x8), which a dedicated server does not send. It is handed over to the interface in
-- cmd-1.txt, cmd-2.txt…: nothing of it is run here. The answers come back as reply-1.txt, reply-2.txt…, each for one player.
local SHOW, hidden, nextCommand, nextReply = "/Script/Chimera.CrGameStateBase:MulticastClientChatCommit", false, 1, 1
local first, lastCommand = {}, {} -- by PlayerId: the identifier sent at the connection, before the game of the player gives its account
local function text(v) return type(v) == "string" and v or v:ToString() end
local function showing(on)
  local f = StaticFindObject(SHOW); if not valid(f) then return end
  local flags = f:GetFunctionFlags(); f:SetFunctionFlags(on and (flags & ~0x8) or (flags | 0x8)); hidden = not on
end
local function onAccount(self)
  pcall(function() local ps = self:get(); local id = text(ps:GetUniqueNetIdAsString()); if not id:match("^%d+$") then first[ps.PlayerId] = id end end)
end
local function command(pc, typed)
  local ps = pc.PlayerState; local id, now = ps.PlayerId, os.time()
  if lastCommand[id] == now then return end -- one a second for each player
  lastCommand[id] = now
  local gs, wave = state(), "?"
  local t = FindFirstOf("CrWaveTimerActor")
  if valid(t) and gs then wave = (t.NextPhase == 0 and not t.bPause) and string.format("%.0f", math.max(0, t.NextTime - 120 - StaticFindObject("/Script/Engine.Default__GameplayStatics"):GetTimeSeconds(gs))) or "-1" end
  local function flat(s) return (s:gsub("%c", " ")) end
  local path = HERE .. "..\\cmd-" .. nextCommand .. ".txt"
  local f = io.open(path .. ".tmp", "w"); if not f then return end
  f:write(table.concat({ tostring(id), flat(text(ps:GetUniqueNetIdAsString())), flat(first[id] or ""), flat(ps:GetPlayerName():ToString()), flat(typed:sub(1, 600)), wave }, "\n") .. "\n"); f:close()
  os.rename(path .. ".tmp", path); nextCommand = nextCommand + 1
end
local function onChat(self, Text)
  local ok, e = pcall(function()
    local typed = Text:get():ToString()
    if config.commands == "on" and typed:sub(1, 1) == "/" then showing(false); command(self:get(), typed); return end
    if config.chat == "on" then keep(self:get().PlayerState:GetPlayerName():ToString(), typed) end
  end)
  if not ok then log("chat: " .. tostring(e)) end
end
local function afterChat() if hidden then showing(true) end end
-- To one player alone: for the time of the call, the message belongs to the connection of that player (0x1000000 in place of 0x4000).
local function whisper(gs, id, words, color)
  local to; for i = 1, #gs.PlayerArray do if gs.PlayerArray[i].PlayerId == id then to = gs.PlayerArray[i]:GetOwner() end end
  if not valid(to) then return end
  local a, new = authorOf(gs, config.signature or "Rupture Atlas")
  words = words:gsub("[<>]", "")
  if COLORS[color] then words = "</><" .. COLORS[color] .. ">" .. words .. "</><Default>" end
  local function send()
    local f = StaticFindObject(SHOW); if not (valid(a) and valid(gs) and valid(to) and valid(f)) then return end
    local flags, owner = f:GetFunctionFlags(), gs:GetOwner()
    f:SetFunctionFlags((flags & ~0x4000) | 0x1000000); gs:SetOwner(to)
    local ok, e = pcall(function() gs:MulticastClientChatCommit(a, words) end)
    gs:SetOwner(owner); f:SetFunctionFlags(flags)
    if not ok then log("answer: " .. tostring(e)) end
  end
  if new then ExecuteWithDelay(2500, function() ExecuteInGameThread(send) end) else send() end
end
local function replyFile() return HERE .. "..\\reply-" .. nextReply .. ".txt" end
local function replies()
  local gs = state(); if not gs then return end
  while true do
    local file = replyFile(); local f = io.open(file, "r"); if not f then return end
    local id, color, words = f:read("l"), f:read("l"), f:read("l"); f:close(); os.remove(file); nextReply = nextReply + 1
    if id and color and words then whisper(gs, tonumber((id:gsub("\r$", ""))), (words:gsub("\r$", "")), (color:gsub("\r$", ""))) end
  end
end
-- Teleportation: go-1.txt, go-2.txt… the character of a player, then a place. The game of the player is told to move, without the fade of
-- the teleporter. Only the character of a connected player, by its full name.
local nextGo = 1
local function goFile() return HERE .. "..\\go-" .. nextGo .. ".txt" end
local function moves()
  local gs = state(); if not gs then return end
  while true do
    local file = goFile(); local f = io.open(file, "r"); if not f then return end
    local who, x, y, z = f:read("l"), f:read("l"), f:read("l"), f:read("l"); f:close(); os.remove(file); nextGo = nextGo + 1
    who, x, y, z = (who or ""):gsub("\r$", ""), tonumber(x), tonumber(y), tonumber(z)
    for i = 1, #gs.PlayerArray do
      local p = gs.PlayerArray[i]:GetPawn()
      if x and y and z and valid(p) and p:GetFullName():match("([^%.]+)$") == who then
        local r = p:K2_GetActorRotation()
        p:ClientTeleportTo({ X = x, Y = y, Z = z }, { Pitch = 0, Yaw = r.Yaw, Roll = 0 }, false, false)
      end
    end
  end
end
local function messages(gs)
  while true do
    local file = HERE .. "..\\say-" .. nextSay .. ".txt"
    local f = io.open(file, "r"); if not f then return end
    local name, text = f:read("l"), f:read("l"); f:close(); os.remove(file); nextSay = nextSay + 1
    if name and text and config.chat == "on" then name, text = name:gsub("\r$", ""), text:gsub("\r$", ""); say(gs, text, nil, name); keep(name, text) end
  end
end

-- Arrival in a custom game ------------------------------------------------------------------------------------------------------------------
-- The game gives the supplies of the skipped tutorial again at every arrival (500 building materials, 1 meteor core), as its "tutorial
-- finished" check is skipped in custom games. The server asks the game of the player to start that sequence by two calls: marked as
-- cosmetic (0x8), a dedicated server does not send them. A player who never had their first events still receives it once.
local COSMETIC, arrival = 0x8, false
local function holdArrival(on)
  for _, n in ipairs({ "InitializeFlowOn_DS_Client", "InitializeFlowOnClient" }) do
    local f = StaticFindObject("/Script/Chimera.CrPlayerControllerBase:" .. n)
    if not valid(f) then log("arrival: function missing, left as the game does it"); return false end
    local flags = f:GetFunctionFlags(); f:SetFunctionFlags(on and (flags | COSMETIC) or (flags & ~COSMETIC))
  end
  return true
end
local function firstArrival(self)
  if not arrival then return end
  local pc = self:get()
  ExecuteWithDelay(3000, function() ExecuteInGameThread(function()
    local ok, e = pcall(function()
      if not arrival or not valid(pc) then return end
      local p = pc:K2_GetPawn(); if not valid(p) or p.bInitialEventsExecuted then return end
      holdArrival(false); local done, why = pcall(function() pc:InitializeFlowOn_DS_Client() end); holdArrival(true)
      if not done then error(why) end
      log("arrival: first events sent to a new player")
    end)
    if not ok then log("arrival: " .. tostring(e)) end
  end) end)
end

-- The levels of the connected players, which the game gives to nobody else: skills.txt, one character a line, its full line last ("end").
-- Only read. The order is the one of the game: movement, combat, survival.
local function levels(gs)
  local out = {}
  for i = 1, #gs.PlayerArray do
    local p = gs.PlayerArray[i]:GetPawn(); local pc = valid(p) and p:GetController()
    if valid(pc) then
      local name, list = p:GetFullName():match("([^%.]+)$"), {}
      for k = 1, #pc.PlayerSkills do local s = pc.PlayerSkills[k]; list[#list + 1] = string.format("%d:%d:%.0f", s.Skill, s.Level, s.Experience) end
      if name and #list > 0 then out[#out + 1] = name .. "\t" .. table.concat(list, "\t") end
    end
  end
  out[#out + 1] = "end"
  local f = io.open(HERE .. "..\\skills.txt", "w"); if f then f:write(table.concat(out, "\n") .. "\n"); f:close() end
end

-- The loop -----------------------------------------------------------------------------------------------------------------------------------
local hooked, last, beat, told = false, nil, 0, false
local function turn()
  local gs = state(); if not gs then return end
  if readConfig() then log("settings read") end
  local want = config.arrival == "on"
  if want ~= arrival then if holdArrival(want) then arrival = want; log("arrival: " .. (want and "corrected" or "as the game does it")) else config.arrival = nil end end
  if arrival and not hooked then hooked = true; RegisterHook("/Script/Engine.PlayerController:ServerAcknowledgePossession", firstArrival) end
  if not heard then heard = true; RegisterHook("/Script/Chimera.CrPlayerControllerBase:ServerChatCommit", onChat, afterChat)
    RegisterHook("/Script/Chimera.CrPlayerStateBase:ServerSendUniqueNetIdToOverrideOnServer", onAccount) end
  announce(gs); messages(gs)
  -- Said once: how many players the session of the game accepts (read only).
  if not told then told = true; local ok, n = pcall(function() return FindFirstOf("GameSession").MaxPlayers end); log("places: " .. (ok and tostring(n) or "not read")) end
  beat = beat + 1
  if beat % 3 == 0 then local ok, e = pcall(levels, gs); if not ok and not config.levels then config.levels = "failed"; log("levels: " .. tostring(e)) end end
  if beat % 15 == 1 then local f = io.open(HERE .. "..\\alive", "w"); if f then f:write(tostring(os.time())); f:close() end end
end
log("module loaded")
LoopAsync(1000, function()
  ExecuteInGameThread(function()
    local ok, e = pcall(turn); e = not ok and tostring(e) or nil
    if e and e ~= last then log("error: " .. e) end
    last = e
  end)
  return false
end)
-- The answers of the commands and the teleportations do not wait for the next turn.
LoopAsync(250, function()
  local f = io.open(replyFile(), "r")
  if f then f:close(); ExecuteInGameThread(function() local ok, e = pcall(replies); if not ok then log("answers: " .. tostring(e)) end end) end
  f = io.open(goFile(), "r")
  if f then f:close(); ExecuteInGameThread(function() local ok, e = pcall(moves); if not ok then log("teleportation: " .. tostring(e)) end end) end
  return false
end)
