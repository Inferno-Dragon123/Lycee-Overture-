local locked = false
local busy = false
local lockAfter = false
local generation = 0
local importPending = true

local function decode(text)
    local ok, value = pcall(JSON.decode, text)
    if ok and type(value) == 'table' then return value end
end

local function notify(message)
    printToAll('EasyLc · ' .. message, {0.77, 0.92, 0.86})
end

local function complete(message)
    busy = false
    if lockAfter then
        locked = true
        lockAfter = false
        message = message .. ' 对局卡图已锁定。'
    end
    notify(message)
end

local function versionFor(url, code, absolute)
    if type(url) ~= 'string' then return nil end
    local prefix = (absolute and config.origin or '') .. '/api/cards/' .. code .. '/localized/'
    if url:sub(1, #prefix) ~= prefix then return nil end
    local version = url:sub(#prefix + 1):match('^([0-9a-f]+)%.png$')
    if version and #version == 32 then return version end
end

local function faceAt(deck, slot)
    if type(deck) == 'table' then return deck[tostring(slot)] or deck[slot] end
end

local function inspect(object)
    if not object or object.isDestroyed() then return nil end
    local data = object.getData()
    if type(data) ~= 'table' then return nil end
    local cards = data.ContainedObjects or {data}
    if #cards ~= config.total then return nil end

    local counts, known, seen, slots = {}, {}, {}, {}
    for _, card in ipairs(cards) do
        local marker = card.GMNotes
        if type(marker) ~= 'string' or marker:sub(1, #config.prefix) ~= config.prefix then return nil end
        local code = marker:sub(#config.prefix + 1)
        if not config.counts[code] then return nil end
        counts[code] = (counts[code] or 0) + 1
        local id = tonumber(card.CardID)
        if not id or id < 100 or id % 1 ~= 0 then return nil end
        local index = math.floor(id / 100)
        local root = faceAt(data.CustomDeck, index)
        local own = faceAt(card.CustomDeck, index)
        if type(root) ~= 'table' or (own and type(own) ~= 'table') then return nil end

        local version = versionFor(root.FaceURL, code, true)
        if not version or (own and not versionFor(own.FaceURL, code, true)) then return nil end
        if own and own.FaceURL ~= root.FaceURL then version = nil end
        if not seen[code] then known[code] = version
        elseif known[code] ~= version then known[code] = nil end
        seen[code] = true
        slots[#slots + 1] = {code = code, root = root, own = own}
    end
    for code, count in pairs(config.counts) do
        if counts[code] ~= count then return nil end
    end
    return {data = data, cards = cards, known = known, slots = slots}
end

local function findDeck()
    local found, snapshot
    for _, object in ipairs(getObjects()) do
        local kind = object.type or object.tag
        if kind == 'Card' or kind == 'Deck' or kind == 'CardCustom' or kind == 'DeckCustom' then
            local candidate = inspect(object)
            if candidate then
                if found then return nil, nil, '桌面上有多副相同的构筑，请只保留需要同步的一副。' end
                found, snapshot = object, candidate
            end
        end
    end
    if not found then return nil, nil, '请先将这副构筑的全部卡牌收回同一个桌面牌堆。' end
    return found, snapshot
end

local function faceUpdates(snapshot, response)
    if type(response.faces) ~= 'table' then return nil end
    local updates, changed = {}, {}
    for _, slot in ipairs(snapshot.slots) do
        local face = response.faces[slot.code]
        if type(face) ~= 'table' or not versionFor(face.url, slot.code, false) then return nil end
        local url = config.origin .. face.url
        for _, target in ipairs({slot.root, slot.own}) do
            if updates[target] and updates[target] ~= url then return nil end
            updates[target] = url
            if target.FaceURL ~= url then changed[slot.code] = true end
        end
    end
    local count = 0
    for _ in pairs(changed) do count = count + 1 end
    return updates, count
end

local function replaceDeck(original, snapshot, updates, changed)
    if original.interactable == false then
        complete('卡组正在被其他操作占用，请稍后重试。')
        return
    end
    local oldLock = original.getLock()
    local oldInteraction = original.interactable
    original.setLock(true)
    original.interactable = false

    for target, url in pairs(updates) do target.FaceURL = url end
    snapshot.data.GUID = nil
    snapshot.data.Locked = true
    for _, card in ipairs(snapshot.cards) do card.GUID = nil end

    local replacement, settled, rolledBack, timer
    local function rollback(message, object)
        if settled then return end
        settled = true
        rolledBack = true
        if timer then Wait.stop(timer) end
        if object and not object.isDestroyed() then object.destruct() end
        if not original.isDestroyed() then
            original.setLock(oldLock)
            original.interactable = oldInteraction
        end
        complete(message)
    end

    local function confirmReplacement(object)
        if settled then
            if rolledBack and object and not object.isDestroyed() then object.destruct() end
            return
        end
        if not object or object.isDestroyed() or original.isDestroyed() then
            rollback('无法确认更新后的卡组，已取消本次更新。', object)
            return
        end
        if object.loading_custom then
            Wait.time(function() confirmReplacement(object) end, 0.25)
            return
        end
        local loaded = inspect(object)
        if not loaded then
            rollback('无法确认更新后的卡组，已取消本次更新。', object)
            return
        end
        settled = true
        Wait.stop(timer)
        original.destruct()
        object.setLock(oldLock)
        object.interactable = oldInteraction
        complete('已更新 ' .. changed .. ' 种卡图。')
    end

    timer = Wait.time(function() rollback('卡组替换超时，已取消本次更新。', replacement) end, 45)
    local ok, spawned = pcall(spawnObjectData, {
        data = snapshot.data,
        callback_function = confirmReplacement,
    })
    if not ok or not spawned then
        rollback('卡组替换失败，已取消本次更新。')
    elseif not settled then
        replacement = spawned
        spawned.interactable = false
    end
end

local function refresh(object, snapshot)
    busy = true
    generation = generation + 1
    local attempt = generation
    local codes = {}
    for code in pairs(config.counts) do codes[#codes + 1] = code end
    table.sort(codes)
    local timer = Wait.time(function()
        if busy and generation == attempt then
            generation = generation + 1
            complete('查询卡图版本超时，沿用现有版本。')
        end
    end, 60)
    local ok = pcall(WebRequest.custom, config.endpoint, 'POST', true,
        JSON.encode({codes = codes, known = next(snapshot.known) and snapshot.known or nil, prepare = true}),
        {['Content-Type'] = 'application/json'}, function(request)
            if not busy or generation ~= attempt then return end
            Wait.stop(timer)
            generation = generation + 1
            local response = not request.is_error and request.response_code == 200 and decode(request.text)
            if not response then complete('查询卡图版本失败，沿用现有版本。') return end
            local current = inspect(object)
            if not current then complete('卡组在查询期间发生变化，请收回全部卡牌后重试。') return end
            local updates, changed = faceUpdates(current, response)
            if not updates then complete('部分卡图暂不可用，沿用现有版本。') return end
            if changed == 0 then complete('卡图已是当前版本。') return end
            replaceDeck(object, current, updates, changed)
        end)
    if not ok and busy and generation == attempt then
        Wait.stop(timer)
        complete('无法发起版本查询，沿用现有版本。')
    end
end

local function requestRefresh(startingGame)
    importPending = false
    if locked then notify('本局卡图已锁定，结束对局后可更新。') return end
    if startingGame then lockAfter = true end
    if busy then return end
    local object, snapshot, message = findDeck()
    if object then refresh(object, snapshot)
    else complete(message) end
end

local function checkAfterImport(remaining)
    if not importPending or locked or busy then return end
    local object, snapshot = findDeck()
    if object and not object.loading_custom then
        importPending = false
        refresh(object, snapshot)
    elseif remaining > 1 then
        Wait.time(function() checkAfterImport(remaining - 1) end, 1)
    end
end

function syncEasyLcCards()
    requestRefresh(false)
end

function beginEasyLcRound()
    requestRefresh(true)
end

function endEasyLcRound()
    importPending = false
    lockAfter = false
    locked = false
    notify('卡图已解锁，可以检查更新。')
end

function onLoad(saved)
    local state = type(saved) == 'string' and saved ~= '' and decode(saved)
    locked = type(state) == 'table' and state.locked == true
    self.addContextMenuItem('同步汉化卡图', syncEasyLcCards)
    self.addContextMenuItem('开局：检查并锁定卡图', beginEasyLcRound)
    self.addContextMenuItem('结束对局：解除卡图锁定', endEasyLcRound)
    if not locked then Wait.time(function() checkAfterImport(45) end, 1) end
end

function onSave()
    return JSON.encode({locked = locked})
end
