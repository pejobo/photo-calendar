"use strict";

(function () {
    const model = globalThis.PhotoCalendarModel;
    const applicationTitle = document.title;
    const elements = {
        pages: document.querySelector("#pages"),
        status: document.querySelector("#status"),
        photoMenu: document.querySelector("#photo-menu"),
        workspace: document.querySelector("#workspace"),
        projectName: document.querySelector("#project-name"),
        currentMonth: document.querySelector("#current-month"),
        zoomLabel: document.querySelector("#zoom-label"),
        undo: document.querySelector("#undo"),
        redo: document.querySelector("#redo"),
        settingsDialog: document.querySelector("#settings-dialog"),
        settingsForm: document.querySelector("#settings-form"),
        helpDialog: document.querySelector("#help-dialog"),
        textsDialog: document.querySelector("#texts-dialog"),
        textList: document.querySelector("#text-list"),
        textForm: document.querySelector("#text-form"),
        textError: document.querySelector("#text-error")
    };
    const imageTypes = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
    const managedImageName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$/;
    let project = model.blankProject();
    let folder = null;
    let images = new Map();
    let month = 0;
    let zoom = .75;
    let navigating = false;
    let selectedIds = new Set();
    let menuPhotoId = null;
    let undoStack = [];
    let redoStack = [];
    let savedProject = snapshot();
    let busy = false;
    let restoringSession = true;
    let viewStorageAvailable = true;

    function readEditorView() {
        const stored = localStorage.getItem("photo-calendar-view");
        if (!stored) return null;
        const view = JSON.parse(stored);
        if (!view || !Number.isInteger(view.month) || view.month < 0 || view.month > 11 ||
            !Number.isFinite(view.zoom) || view.zoom < .35 || view.zoom > 3 ||
            !Number.isFinite(view.left) || view.left < 0 || !Number.isFinite(view.top) || view.top < 0) {
            throw new Error("Stored editor view is invalid.");
        }
        return view;
    }

    function rememberEditorView() {
        if (restoringSession || !viewStorageAvailable) return;
        try {
            localStorage.setItem("photo-calendar-view", JSON.stringify({
                month, zoom, left: elements.workspace.scrollLeft, top: elements.workspace.scrollTop
            }));
        } catch (error) {
            viewStorageAvailable = false;
            showStatus("Cannot remember the editor view for next time.", true, error);
        }
    }

    async function recentFolder(handle) {
        const database = await new Promise((resolve, reject) => {
            const request = indexedDB.open("photo-calendar", 1);
            request.onupgradeneeded = () => request.result.createObjectStore("recent");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        try {
            return await new Promise((resolve, reject) => {
                const transaction = database.transaction("recent", handle === undefined ? "readonly" : "readwrite");
                const request = handle === undefined
                    ? transaction.objectStore("recent").get("folder")
                    : transaction.objectStore("recent").put(handle, "folder");
                transaction.oncomplete = () => resolve(request.result);
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error);
            });
        } finally {
            database.close();
        }
    }

    function isDirty() {
        return JSON.stringify(project) !== JSON.stringify(savedProject);
    }

    function showStatus(message, error = false, cause) {
        elements.status.textContent = message;
        elements.status.classList.toggle("error", error);
        if (error) logError(message, cause);
    }

    function logError(message, cause) {
        const detail = message.startsWith("Invalid note:") ? "Invalid note key or text."
            : /^Invalid photo \d+:/.test(message) || message.startsWith("Invalid year,") || !cause
                ? message : "File operation failed; see the in-app status for details.";
        console.error("Photo Calendar error:", detail, cause ? { type: cause.name, underlyingType: cause.cause?.name } : "");
    }

    function showTextError(message, cause) {
        elements.textError.textContent = message;
        logError(message, cause);
    }

    function updateControls() {
        document.querySelectorAll(".toolbar button").forEach(button => { button.disabled = busy; });
        elements.undo.disabled = busy || undoStack.length === 0;
        elements.redo.disabled = busy || redoStack.length === 0;
        document.getElementById("text-undo").disabled = busy || undoStack.length === 0;
        document.getElementById("text-redo").disabled = busy || redoStack.length === 0;
        elements.currentMonth.textContent = new Intl.DateTimeFormat(project.language, { month: "long", year: "numeric" })
            .format(new Date(project.year, month, 1));
        elements.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
        elements.pages.style.setProperty("--editor-scale", zoom);
        const projectName = folder ? folder.name : "Untitled project";
        elements.projectName.textContent = `${projectName}${isDirty() ? " *" : ""}`;
    }

    function snapshot() {
        return structuredClone(project);
    }

    function record(before) {
        if (JSON.stringify(before) === JSON.stringify(project)) return;
        undoStack.push(before);
        redoStack = [];
        updateControls();
    }

    function noteKey(monthIndex, day) {
        return `${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }

    function monthOptions(select, selectedMonth) {
        select.replaceChildren(...Array.from({ length: 12 }, (_, index) => {
            const option = document.createElement("option");
            option.value = index;
            option.textContent = new Intl.DateTimeFormat(project.language, { month: "long" })
                .format(new Date(project.year, index, 1));
            return option;
        }));
        select.value = String(selectedMonth);
    }

    function saveTextEntry(originalKey, monthValue, dayValue, text) {
        const monthIndex = Number(monthValue);
        const day = Number(dayValue);
        if (!Number.isInteger(monthIndex) || monthIndex < 0 || monthIndex > 11 ||
            !Number.isInteger(day) || day < 1 || day > model.daysInMonth(2000, monthIndex)) {
            showTextError("Enter a valid month and day (February 29 is allowed).");
            return null;
        }
        if (!text.trim()) {
            showTextError("Enter text, or use Delete to remove an existing entry.");
            return null;
        }
        const key = noteKey(monthIndex, day);
        if (key !== originalKey && Object.hasOwn(project.notes, key)) {
            showTextError("A text already exists for this date. Edit that entry instead.");
            return null;
        }
        const notes = { ...project.notes };
        if (originalKey) delete notes[originalKey];
        notes[key] = text;
        try {
            model.validateProject({ ...project, notes });
        } catch (error) {
            showTextError(error.message, error);
            return null;
        }
        const before = snapshot();
        project.notes = notes;
        record(before);
        render();
        elements.textError.textContent = "";
        if (key !== originalKey) renderTextList();
        return key;
    }

    function renderTextList() {
        const scrollTop = elements.textList.scrollTop;
        elements.textList.replaceChildren();
        const entries = Object.entries(project.notes).sort(([first], [second]) => first.localeCompare(second));
        for (const [key, text] of entries) {
            const [monthNumber, day] = key.split("-").map(Number);
            const row = document.createElement("div");
            row.className = "text-entry";
            row.dataset.key = key;
            const monthSelect = document.createElement("select");
            monthOptions(monthSelect, monthNumber - 1);
            monthSelect.setAttribute("aria-label", `Month for ${key}`);
            const dayInput = document.createElement("input");
            dayInput.type = "number";
            dayInput.min = 1;
            dayInput.max = 31;
            dayInput.value = day;
            dayInput.setAttribute("aria-label", `Day for ${key}`);
            const textInput = document.createElement("textarea");
            textInput.maxLength = 40;
            textInput.rows = 2;
            textInput.value = text;
            textInput.setAttribute("aria-label", `Text for ${key}`);
            const save = () => saveTextEntry(key, monthSelect.value, dayInput.value, textInput.value);
            monthSelect.addEventListener("change", save);
            dayInput.addEventListener("change", save);
            textInput.addEventListener("change", save);
            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = "Delete";
            remove.setAttribute("aria-label", `Delete text for ${key}`);
            remove.addEventListener("click", () => {
                const before = snapshot();
                delete project.notes[key];
                record(before);
                render();
                renderTextList();
                elements.textError.textContent = "";
            });
            row.append(monthSelect, dayInput, textInput, remove);
            elements.textList.append(row);
        }
        elements.textList.append(elements.textForm);
        elements.textList.scrollTop = scrollTop;
    }

    function photoElement(photo) {
        const element = document.createElement("div");
        element.className = "photo";
        element.dataset.id = photo.id;
        element.tabIndex = 0;
        element.setAttribute("role", "button");
        element.setAttribute("aria-pressed", selectedIds.has(photo.id));
        element.setAttribute("aria-label", `Photo in ${new Intl.DateTimeFormat(project.language, { month: "long" }).format(new Date(project.year, photo.month, 1))}. Arrow keys move, Shift and arrows resize, Ctrl and arrows crop, Ctrl and Enter extend the selection.`);
        const image = document.createElement("img");
        image.src = images.get(photo.id).url;
        image.alt = "";
        image.draggable = false;
        const viewport = document.createElement("div");
        viewport.className = "photo-viewport";
        viewport.append(image);
        element.append(viewport);
        for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
            const handle = document.createElement("span");
            handle.className = `resize-handle resize-${corner}`;
            element.append(handle);
        }
        const rotation = document.createElement("span");
        rotation.className = "rotate-handle";
        element.append(rotation);
        const imageRotation = document.createElement("span");
        imageRotation.className = "image-rotate-handle";
        element.append(imageRotation);
        for (const [action, label, icon] of [
            ["zoom", "Drag up or down to zoom the image", "+"],
            ["pan", "Drag to pan the image", "✥"]
        ]) {
            const control = document.createElement("span");
            control.className = `photo-overlay photo-${action}`;
            control.title = label;
            control.setAttribute("aria-hidden", "true");
            control.textContent = icon;
            element.append(control);
        }
        const deleteControl = document.createElement("button");
        deleteControl.type = "button";
        deleteControl.className = "photo-overlay photo-delete";
        deleteControl.setAttribute("aria-label", "Remove photo");
        deleteControl.title = "Remove photo";
        deleteControl.textContent = "×";
        deleteControl.addEventListener("pointerdown", event => event.stopPropagation());
        deleteControl.addEventListener("keydown", event => event.stopPropagation());
        deleteControl.addEventListener("click", event => {
            event.stopPropagation();
            removePhoto(photo.id);
        });
        element.append(deleteControl);
        positionPhoto(element, photo);
        element.classList.toggle("selected", selectedIds.has(photo.id));
        element.addEventListener("pointerdown", event => beginPhotoGesture(event, photo, element));
        element.addEventListener("contextmenu", event => {
            if (busy) return;
            event.preventDefault();
            if (!selectedIds.has(photo.id)) selectPhoto(photo.id);
            menuPhotoId = photo.id;
            const ordered = orderedPhotos(photo.month);
            const position = ordered.findIndex(item => item.id === photo.id);
            document.getElementById("layer-up").disabled = position === ordered.length - 1;
            document.getElementById("layer-top").disabled = position === ordered.length - 1;
            document.getElementById("layer-down").disabled = position === 0;
            document.getElementById("layer-bottom").disabled = position === 0;
            elements.photoMenu.hidden = false;
            const { width, height } = elements.photoMenu.getBoundingClientRect();
            elements.photoMenu.style.left = `${clamp(event.clientX, 0, window.innerWidth - width)}px`;
            elements.photoMenu.style.top = `${clamp(event.clientY, 0, window.innerHeight - height)}px`;
            elements.photoMenu.querySelector("button:not(:disabled)").focus();
        });
        element.addEventListener("click", event => {
            if (event.detail === 0) selectPhoto(photo.id);
        });
        element.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                if (event.ctrlKey) togglePhotoSelection(photo.id);
                else selectPhoto(selectedIds.has(photo.id) && selectedIds.size === 1 ? null : photo.id);
                return;
            }
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key) &&
                !event.altKey && !event.metaKey) {
                if (!selectedIds.has(photo.id)) selectPhoto(photo.id);
            } else if (event.key === "Delete" || event.key === "Backspace") {
                event.preventDefault();
                if (!selectedIds.has(photo.id)) selectPhoto(photo.id);
                removePhoto();
            }
        });
        return element;
    }

    function adjustSelectedPhotos(event, dx, dy) {
        const photos = selectedPhotos();
        const elementById = new Map(Array.from(elements.pages.querySelectorAll(".photo"), item => [item.dataset.id, item]));
        if (!photos.length || photos.some(photo => !elementById.has(photo.id))) {
            showStatus("The selected photo is no longer available.", true);
            return;
        }
        const before = snapshot();
        const targets = photos.map(photo => ({ photo, initial: { ...photo } }));
        const area = elementById.get(photos[0].id).parentElement.getBoundingClientRect();
        const horizontal = dx / area.width * 100;
        const vertical = dy / area.height * 100;
        if (event.ctrlKey) {
            for (const { photo, initial } of targets) cropPhoto(photo, initial, "bottom-right", horizontal, vertical, area);
        } else if (event.shiftKey) {
            resizePhotos(targets, "bottom-right", horizontal, vertical);
        } else {
            movePhotos(targets, horizontal, vertical);
        }
        try {
            model.validateProject(project);
        } catch (error) {
            for (const { photo, initial } of targets) Object.assign(photo, initial);
            showStatus(error.message, true, error);
            return;
        }
        for (const { photo } of targets) positionPhoto(elementById.get(photo.id), photo);
        record(before);
    }

    function positionPhoto(element, photo) {
        element.style.left = `${photo.x}%`;
        element.style.top = `${photo.y}%`;
        element.style.width = `${photo.width}%`;
        element.style.height = `${photo.height}%`;
        element.style.transform = `rotate(${photo.rotation}deg)`;
        element.style.zIndex = photo.z;
        const image = element.querySelector("img");
        image.style.left = `${(photo.imageX - photo.x) / photo.width * 100}%`;
        image.style.top = `${(photo.imageY - photo.y) / photo.height * 100}%`;
        image.style.width = `${photo.imageWidth / photo.width * 100}%`;
        image.style.height = `${photo.imageHeight / photo.height * 100}%`;
        image.style.transform = `rotate(${photo.imageRotation || 0}deg) scale(${imageCoverScale(photo)})`;
        if (element.isConnected && element.classList.contains("selected")) positionImageRotationHandle(element);
    }

    function positionImageRotationHandle(element) {
        element.classList.remove("image-handle-inside");
        const handle = element.querySelector(".image-rotate-handle").getBoundingClientRect();
        const area = element.parentElement.getBoundingClientRect();
        element.classList.toggle("image-handle-inside", handle.bottom > area.bottom);
    }

    function imageCoverScale(photo) {
        const radians = (photo.imageRotation || 0) * Math.PI / 180;
        const cosine = Math.cos(radians);
        const sine = Math.sin(radians);
        const centerX = photo.imageX + photo.imageWidth / 2;
        const centerY = photo.imageY + photo.imageHeight / 2;
        let scale = 1;
        for (const x of [photo.x, photo.x + photo.width]) {
            for (const y of [photo.y, photo.y + photo.height]) {
                const dx = x - centerX;
                const dy = y - centerY;
                scale = Math.max(scale,
                    Math.abs(cosine * dx + sine * dy) * 2 / photo.imageWidth,
                    Math.abs(-sine * dx + cosine * dy) * 2 / photo.imageHeight);
            }
        }
        return scale;
    }

    function createPage(monthIndex) {
        const frame = document.createElement("div");
        frame.className = `page-frame${monthIndex === month ? " active" : ""}`;
        const page = document.createElement("section");
        page.className = `page${monthIndex === month ? " active" : ""}`;
        page.dataset.month = monthIndex;
        page.style.setProperty("--inset", `${project.inset}mm`);
        page.setAttribute("aria-label", new Intl.DateTimeFormat(project.language, { month: "long", year: "numeric" })
            .format(new Date(project.year, monthIndex, 1)));
        frame.addEventListener("pointerdown", () => setActiveMonth(monthIndex));
        frame.addEventListener("focusin", () => setActiveMonth(monthIndex));
        const content = document.createElement("div");
        content.className = "page-content";
        const photoArea = document.createElement("div");
        photoArea.className = "photo-area";
        photoArea.setAttribute("aria-label", "Drop photos here");
        photoArea.addEventListener("dragover", event => {
            if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
                photoArea.classList.add("drag-over");
            }
        });
        photoArea.addEventListener("dragleave", () => photoArea.classList.remove("drag-over"));
        photoArea.addEventListener("drop", event => {
            photoArea.classList.remove("drag-over");
            event.preventDefault();
            event.stopPropagation();
            page.classList.remove("drag-over");
            runTask(() => importPhotos(Array.from(event.dataTransfer.files), monthIndex));
        });
        photoArea.addEventListener("pointerdown", event => {
            if (event.target === photoArea) selectPhoto(null);
        });
        for (const photo of project.photos.filter(item => item.month === monthIndex)) {
            photoArea.append(photoElement(photo));
        }
        const calendar = document.createElement("div");
        calendar.className = "calendar";
        const title = document.createElement("h2");
        title.className = "month-title";
        title.textContent = new Intl.DateTimeFormat(project.language, {
            month: "long", ...(project.showYear ? { year: "numeric" } : {})
        }).format(new Date(project.year, monthIndex, 1));
        const grid = document.createElement("div");
        grid.className = "calendar-grid";
        const formatter = new Intl.DateTimeFormat(project.language, { weekday: project.showFullDayNames ? "long" : "short" });
        const sunday = new Date(2023, 0, 1);
        const weekStart = project.language === "de" ? 1 : 0;
        for (let column = 0; column < 7; column++) {
            const heading = document.createElement("div");
            heading.className = "weekday";
            heading.textContent = formatter.format(new Date(2023, 0, sunday.getDate() + (column + weekStart) % 7));
            grid.append(heading);
        }
        const rows = model.weekRows(project.year, monthIndex, project.language);
        grid.style.gridTemplateRows = `min-content repeat(${rows}, minmax(0, 1fr))`;
        const offset = model.firstDayOffset(project.year, monthIndex, project.language);
        const count = model.daysInMonth(project.year, monthIndex);
        for (let cell = 0; cell < rows * 7; cell++) {
            const day = cell - offset + 1;
            const wrapper = document.createElement("div");
            if (day < 1 || day > count) {
                wrapper.className = "empty-day";
            } else {
                wrapper.className = `day${day <= 7 ? " day-top-edge" : ""}${cell % 7 === 0 || day === 1 ? " day-left-edge" : ""}`;
                const number = document.createElement("span");
                number.className = "day-number";
                number.textContent = day;
                const note = document.createElement("textarea");
                const key = noteKey(monthIndex, day);
                note.value = project.notes[key] || "";
                note.maxLength = 40;
                note.setAttribute("aria-label", `${title.textContent} ${day} note`);
                const printedNote = document.createElement("div");
                printedNote.className = "printed-note";
                printedNote.textContent = note.value;
                let before;
                note.addEventListener("focus", () => { before = snapshot(); });
                note.addEventListener("input", () => {
                    if (note.value.split("\n").length > 3) {
                        note.value = note.value.split("\n").slice(0, 3).join("\n");
                        showStatus("Notes can contain at most three lines.", true);
                    }
                    if (note.value) project.notes[key] = note.value;
                    else delete project.notes[key];
                    printedNote.textContent = note.value;
                    updateControls();
                });
                note.addEventListener("blur", () => {
                    if (before) record(before);
                    before = null;
                });
                wrapper.append(number, note, printedNote);
            }
            grid.append(wrapper);
        }
        calendar.append(title, grid);
        content.append(photoArea, calendar);
        page.append(content);
        page.addEventListener("dragover", event => {
            if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
                page.classList.add("drag-over");
            }
        });
        page.addEventListener("dragleave", event => {
            if (!(event.relatedTarget instanceof Node) || !page.contains(event.relatedTarget)) page.classList.remove("drag-over");
        });
        page.addEventListener("drop", event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            page.classList.remove("drag-over");
            photoArea.classList.remove("drag-over");
            runTask(() => importPhotos(Array.from(event.dataTransfer.files), monthIndex));
        });
        frame.append(page);
        return frame;
    }

    function render() {
        closePhotoMenu();
        elements.pages.replaceChildren(...Array.from({ length: 12 }, (_, index) => createPage(index)));
        for (const selected of elements.pages.querySelectorAll(".photo.selected")) positionImageRotationHandle(selected);
        updateControls();
    }

    function closePhotoMenu() {
        elements.photoMenu.hidden = true;
    }

    function selectedPhotos() {
        return project.photos.filter(photo => selectedIds.has(photo.id));
    }

    function applySelection() {
        document.querySelectorAll(".photo").forEach(element => {
            const selected = selectedIds.has(element.dataset.id);
            element.classList.toggle("selected", selected);
            element.setAttribute("aria-pressed", selected);
            if (selected) positionImageRotationHandle(element);
        });
        updateControls();
    }

    function selectPhoto(id) {
        selectedIds = new Set(id ? [id] : []);
        if (id) {
            const photo = project.photos.find(item => item.id === id);
            if (photo) setActiveMonth(photo.month);
        }
        applySelection();
    }

    function togglePhotoSelection(id) {
        const photo = project.photos.find(item => item.id === id);
        if (!photo) return;
        if (selectedIds.has(id)) {
            selectedIds.delete(id);
        } else {
            // Multi-selection is limited to one page: selecting in another month restarts it.
            const sameMonth = selectedPhotos().every(item => item.month === photo.month);
            selectedIds = sameMonth ? new Set([...selectedIds, id]) : new Set([id]);
            setActiveMonth(photo.month);
        }
        applySelection();
    }

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function beginPhotoGesture(event, photo, element) {
        if (event.button !== 0 || busy) return;
        event.preventDefault();
        const wasSelected = selectedIds.has(photo.id);
        if (!wasSelected && !event.ctrlKey) selectPhoto(photo.id);
        const area = element.parentElement.getBoundingClientRect();
        const before = snapshot();
        const start = { x: event.clientX, y: event.clientY, photo: { ...photo } };
        const resizeCorner = event.target.classList.contains("resize-handle")
            ? [...event.target.classList].find(name => name.startsWith("resize-") && name !== "resize-handle").slice(7)
            : null;
        const cropping = event.shiftKey && !!resizeCorner;
        const rotating = event.target.classList.contains("rotate-handle");
        const rotatingImage = event.target.classList.contains("image-rotate-handle");
        const zooming = (event.shiftKey || event.target.classList.contains("photo-zoom"))
            && !rotating && !rotatingImage && !resizeCorner;
        const panning = (event.ctrlKey || event.target.classList.contains("photo-pan"))
            && !zooming && !rotating && !rotatingImage && !resizeCorner;
        if (!rotating && !rotatingImage && !resizeCorner && !zooming && !panning) {
            beginPhotoMove(event, photo, element, wasSelected);
            return;
        }
        const group = resizeCorner && !cropping && wasSelected && selectedIds.size > 1 ? selectedPhotos() : [photo];
        const startStates = new Map(group.map(item => [item.id, { ...item }]));
        const groupElements = new Map(Array.from(element.parentElement.querySelectorAll(".photo"), item => [item.dataset.id, item]));
        function positionGroup() {
            for (const item of group) {
                const target = groupElements.get(item.id);
                if (target) positionPhoto(target, item);
            }
        }
        function restoreGroup() {
            for (const item of group) Object.assign(item, startStates.get(item.id));
            positionGroup();
        }
        element.classList.toggle("cropping", cropping);
        const center = element.getBoundingClientRect();
        const centerX = center.x + center.width / 2;
        const centerY = center.y + center.height / 2;
        const initialAngle = Math.atan2(start.y - centerY, start.x - centerX);
        const angle = start.photo.rotation * Math.PI / 180;
        let moved = false;
        element.setPointerCapture(event.pointerId);
        function move(pointer) {
            const screenDx = pointer.clientX - start.x;
            const screenDy = pointer.clientY - start.y;
            if (Math.hypot(screenDx, screenDy) >= 5) moved = true;
            const localDx = Math.cos(angle) * screenDx + Math.sin(angle) * screenDy;
            const localDy = -Math.sin(angle) * screenDx + Math.cos(angle) * screenDy;
            const dx = localDx / area.width * 100;
            const dy = localDy / area.height * 100;
            if (rotating) {
                const currentAngle = Math.atan2(pointer.clientY - centerY, pointer.clientX - centerX);
                photo.rotation = (Math.round(start.photo.rotation + (currentAngle - initialAngle) * 180 / Math.PI) + 360) % 360;
            } else if (rotatingImage) {
                const currentAngle = Math.atan2(pointer.clientY - centerY, pointer.clientX - centerX);
                photo.imageRotation = (Math.round((start.photo.imageRotation || 0) + (currentAngle - initialAngle) * 180 / Math.PI) + 360) % 360;
            } else if (resizeCorner) {
                if (event.shiftKey) cropPhoto(photo, start.photo, resizeCorner, dx, dy, area);
                else resizePhotos(group.map(item => ({ photo: item, initial: startStates.get(item.id) })), resizeCorner, dx, dy, start.photo);
            } else if (zooming) {
                zoomPhotoImage(photo, start.photo, screenDy);
            } else if (panning) {
                photo.imageX = clamp(start.photo.imageX + dx, photo.x + photo.width - photo.imageWidth, photo.x);
                photo.imageY = clamp(start.photo.imageY + dy, photo.y + photo.height - photo.imageHeight, photo.y);
            }
            positionGroup();
        }
        function end(pointer) {
            element.classList.remove("cropping");
            element.removeEventListener("pointermove", move);
            element.removeEventListener("pointerup", end);
            element.removeEventListener("pointercancel", cancel);
            if (element.hasPointerCapture(pointer.pointerId)) element.releasePointerCapture(pointer.pointerId);
            try {
                model.validateProject(project);
            } catch (error) {
                restoreGroup();
                showStatus(error.message, true, error);
                return;
            }
            record(before);
            // Ctrl+click without a drag toggles the photo in the multi-selection instead of panning.
            if (panning && event.ctrlKey && !moved) togglePhotoSelection(photo.id);
        }
        function cancel(pointer) {
            element.classList.remove("cropping");
            restoreGroup();
            element.removeEventListener("pointermove", move);
            element.removeEventListener("pointerup", end);
            element.removeEventListener("pointercancel", cancel);
            if (element.hasPointerCapture(pointer.pointerId)) element.releasePointerCapture(pointer.pointerId);
        }
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", end);
        element.addEventListener("pointercancel", cancel);
    }

    function beginPhotoMove(event, photo, element, wasSelected) {
        const startX = event.clientX;
        const startY = event.clientY;
        const bounds = element.getBoundingClientRect();
        const grabX = (startX - bounds.left) / bounds.width;
        const grabY = (startY - bounds.top) / bounds.height;
        const dragElements = wasSelected && selectedIds.size > 1
            ? Array.from(element.parentElement.querySelectorAll(".photo.selected"))
            : [element];
        const dragItems = dragElements.map(item => ({ element: item, bounds: item.getBoundingClientRect(), ghost: null }));
        let dragging = false;
        let targetPage = null;
        let pointerX = startX;
        let pointerY = startY;
        let scrollFrame = 0;
        element.setPointerCapture(event.pointerId);
        function highlightTarget() {
            targetPage?.classList.remove("drag-over");
            targetPage = document.elementFromPoint(pointerX, pointerY)?.closest("#pages .page") || null;
            targetPage?.classList.add("drag-over");
        }
        function scrollDuringDrag() {
            const workspace = elements.workspace.getBoundingClientRect();
            const delta = pointerY < workspace.top + 36 ? -12 : pointerY > workspace.bottom - 36 ? 12 : 0;
            if (delta) {
                const before = elements.workspace.scrollTop;
                elements.workspace.scrollTop += delta;
                if (elements.workspace.scrollTop !== before) highlightTarget();
            }
            scrollFrame = requestAnimationFrame(scrollDuringDrag);
        }
        function move(pointer) {
            pointerX = pointer.clientX;
            pointerY = pointer.clientY;
            const dx = pointer.clientX - startX;
            const dy = pointer.clientY - startY;
            if (!dragging && Math.hypot(dx, dy) < 5) return;
            if (!dragging) {
                dragging = true;
                for (const item of dragItems) {
                    item.ghost = item.element.cloneNode(true);
                    item.ghost.classList.add("photo-drag-ghost");
                    item.ghost.setAttribute("aria-hidden", "true");
                    item.ghost.tabIndex = -1;
                    item.ghost.style.width = `${item.bounds.width}px`;
                    item.ghost.style.height = `${item.bounds.height}px`;
                    document.body.append(item.ghost);
                    item.element.style.opacity = ".35";
                }
                scrollFrame = requestAnimationFrame(scrollDuringDrag);
            }
            for (const item of dragItems) {
                item.ghost.style.left = `${item.bounds.left + dx}px`;
                item.ghost.style.top = `${item.bounds.top + dy}px`;
            }
            highlightTarget();
        }
        function finish(pointer) {
            element.removeEventListener("pointermove", move);
            element.removeEventListener("pointerup", end);
            element.removeEventListener("pointercancel", cancel);
            if (element.hasPointerCapture(pointer.pointerId)) element.releasePointerCapture(pointer.pointerId);
            cancelAnimationFrame(scrollFrame);
            for (const item of dragItems) {
                item.ghost?.remove();
                item.element.style.opacity = "";
            }
            targetPage?.classList.remove("drag-over");
        }
        function end(pointer) {
            if (dragging) highlightTarget();
            const destination = targetPage;
            const moved = dragging;
            finish(pointer);
            if (moved) {
                element.addEventListener("click", suppressClick, { once: true });
                setTimeout(() => element.removeEventListener("click", suppressClick), 0);
                if (destination) {
                    movePhotoInGrid(photo.id, Number(destination.dataset.month), pointer, destination.querySelector(".photo-area"),
                        grabX, grabY);
                }
            } else if (wasSelected) {
                // A plain click on one photo of a multi-selection collapses to that photo; a second click deselects.
                selectPhoto(selectedIds.size > 1 ? photo.id : null);
            }
        }
        function suppressClick(click) {
            click.stopPropagation();
        }
        function cancel(pointer) {
            finish(pointer);
        }
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", end);
        element.addEventListener("pointercancel", cancel);
    }

    function resizeScale(initial, corner, dx, dy) {
        const left = corner.endsWith("left");
        const top = corner.startsWith("top");
        const horizontal = (left ? -dx : dx) / initial.width;
        const vertical = (top ? -dy : dy) / initial.height;
        return 1 + (Math.abs(horizontal) > Math.abs(vertical) ? horizontal : vertical);
    }

    function resizePhotos(targets, corner, dx, dy, lead = targets[0].initial) {
        const left = corner.endsWith("left");
        const top = corner.startsWith("top");
        let scale = resizeScale(lead, corner, dx, dy);
        // Every photo's allowed scale interval contains 1, so sequential clamping yields a scale valid for all.
        for (const { initial } of targets) {
            const anchorX = initial.x + (left ? initial.width : 0);
            const anchorY = initial.y + (top ? initial.height : 0);
            scale = clamp(scale,
                Math.max(1 / initial.width, 1 / initial.height),
                Math.min((left ? anchorX : 100 - anchorX) / initial.width, (top ? anchorY : 100 - anchorY) / initial.height));
        }
        for (const { photo, initial } of targets) {
            const anchorX = initial.x + (left ? initial.width : 0);
            const anchorY = initial.y + (top ? initial.height : 0);
            photo.width = initial.width * scale;
            photo.height = initial.height * scale;
            photo.x = left ? anchorX - photo.width : anchorX;
            photo.y = top ? anchorY - photo.height : anchorY;
            photo.imageX = anchorX + (initial.imageX - anchorX) * scale;
            photo.imageY = anchorY + (initial.imageY - anchorY) * scale;
            photo.imageWidth = initial.imageWidth * scale;
            photo.imageHeight = initial.imageHeight * scale;
        }
    }

    function movePhotos(targets, horizontal, vertical) {
        let dx = horizontal;
        let dy = vertical;
        // Clamp the shared delta so every photo stays on the page and relative positions are kept.
        for (const { initial } of targets) {
            dx = clamp(dx, -initial.x, 100 - initial.width - initial.x);
            dy = clamp(dy, -initial.y, 100 - initial.height - initial.y);
        }
        for (const { photo, initial } of targets) {
            photo.x = initial.x + dx;
            photo.y = initial.y + dy;
            photo.imageX = initial.imageX + dx;
            photo.imageY = initial.imageY + dy;
        }
    }

    function cropPhoto(photo, initial, corner, dx, dy, area) {
        // Keep the visible image fixed when cropping a rotated frame changes its automatic cover scale.
        const scale = Math.min(imageCoverScale(initial), 10000 / initial.imageWidth, 10000 / initial.imageHeight);
        photo.x = initial.x;
        photo.y = initial.y;
        photo.width = initial.width;
        photo.height = initial.height;
        photo.imageWidth = initial.imageWidth * scale;
        photo.imageHeight = initial.imageHeight * scale;
        photo.imageX = initial.imageX - (photo.imageWidth - initial.imageWidth) / 2;
        photo.imageY = initial.imageY - (photo.imageHeight - initial.imageHeight) / 2;
        const right = initial.x + initial.width;
        const bottom = initial.y + initial.height;
        if (corner.endsWith("left")) {
            photo.x = clamp(initial.x + dx, Math.max(0, photo.imageX), right - 1);
            photo.width = right - photo.x;
        } else {
            photo.width = clamp(initial.width + dx, 1, Math.min(100, photo.imageX + photo.imageWidth) - initial.x);
        }
        if (corner.startsWith("top")) {
            photo.y = clamp(initial.y + dy, Math.max(0, photo.imageY), bottom - 1);
            photo.height = bottom - photo.y;
        } else {
            photo.height = clamp(initial.height + dy, 1, Math.min(100, photo.imageY + photo.imageHeight) - initial.y);
        }
        keepCropInsideImage(photo, initial, area);
    }

    function keepCropInsideImage(photo, initial, area) {
        const target = { x: photo.x, y: photo.y, width: photo.width, height: photo.height };
        const imageX = photo.imageX;
        const imageY = photo.imageY;
        const angle = initial.rotation * Math.PI / 180;
        const cosine = Math.cos(angle);
        const sine = Math.sin(angle);
        function positionAt(fraction) {
            for (const key of ["x", "y", "width", "height"]) {
                photo[key] = initial[key] + (target[key] - initial[key]) * fraction;
            }
            // Anchor the opposite screen corner and keep the image fixed as the rotation center moves.
            const centerDx = (photo.x + photo.width / 2 - initial.x - initial.width / 2) / 100 * area.width;
            const centerDy = (photo.y + photo.height / 2 - initial.y - initial.height / 2) / 100 * area.height;
            const shiftX = ((cosine - 1) * centerDx - sine * centerDy) / area.width * 100;
            const shiftY = (sine * centerDx + (cosine - 1) * centerDy) / area.height * 100;
            photo.x += shiftX;
            photo.y += shiftY;
            photo.imageX = imageX + shiftX;
            photo.imageY = imageY + shiftY;
            return photo.x >= 0 && photo.y >= 0 && photo.x + photo.width <= 100 &&
                photo.y + photo.height <= 100 &&
                photo.imageX <= photo.x + 1e-8 && photo.imageY <= photo.y + 1e-8 &&
                photo.imageX + photo.imageWidth >= photo.x + photo.width - 1e-8 &&
                photo.imageY + photo.imageHeight >= photo.y + photo.height - 1e-8 &&
                imageCoverScale(photo) <= 1 + 1e-8;
        }
        if (positionAt(1)) return;
        let allowed = 0;
        let blocked = 1;
        while (blocked - allowed > 1e-6) {
            const fraction = (allowed + blocked) / 2;
            if (positionAt(fraction)) allowed = fraction;
            else blocked = fraction;
        }
        positionAt(allowed);
    }

    function zoomPhotoImage(photo, initial, screenDy) {
        const scale = clamp(imageCoverScale(initial) * Math.exp(-screenDy / 180),
            Math.max(photo.width / initial.imageWidth, photo.height / initial.imageHeight),
            Math.min(10000 / initial.imageWidth, 10000 / initial.imageHeight));
        const centerX = photo.x + photo.width / 2;
        const centerY = photo.y + photo.height / 2;
        photo.imageWidth = initial.imageWidth * scale;
        photo.imageHeight = initial.imageHeight * scale;
        photo.imageX = clamp(centerX + (initial.imageX - centerX) * scale,
            photo.x + photo.width - photo.imageWidth, photo.x);
        photo.imageY = clamp(centerY + (initial.imageY - centerY) * scale,
            photo.y + photo.height - photo.imageHeight, photo.y);
    }

    function removePhoto(id = null) {
        const ids = id ? new Set([id]) : new Set(selectedIds);
        if (!ids.size) return;
        const before = snapshot();
        project.photos = project.photos.filter(photo => !ids.has(photo.id));
        selectedIds = new Set([...selectedIds].filter(selected => !ids.has(selected)));
        record(before);
        render();
    }

    function movePhotoInGrid(id, targetMonth, event, targetArea, grabX, grabY) {
        const photo = project.photos.find(item => item.id === id);
        if (!photo) return;
        const group = selectedIds.has(id) ? selectedPhotos() : [photo];
        const area = targetArea.getBoundingClientRect();
        let dx = (event.clientX - area.left) / area.width * 100 - grabX * photo.width - photo.x;
        let dy = (event.clientY - area.top) / area.height * 100 - grabY * photo.height - photo.y;
        // Clamp the shared delta so every photo of the selection stays on the page.
        for (const item of group) {
            dx = clamp(dx, -item.x, 100 - item.width - item.x);
            dy = clamp(dy, -item.y, 100 - item.height - item.y);
        }
        const before = snapshot();
        let z = Math.max(0, ...project.photos.filter(item => item.month === targetMonth).map(item => item.z));
        for (const item of [...group].sort((first, second) => first.z - second.z)) {
            item.imageX += dx;
            item.imageY += dy;
            item.x += dx;
            item.y += dy;
            if (item.month !== targetMonth) {
                item.z = ++z;
                item.month = targetMonth;
            }
        }
        record(before);
        render();
        setActiveMonth(targetMonth);
    }

    function orderedPhotos(monthIndex) {
        return project.photos.filter(photo => photo.month === monthIndex).sort((a, b) => a.z - b.z);
    }

    function movePhotoLayer(direction) {
        const photo = project.photos.find(item => item.id === menuPhotoId);
        if (!photo) return;
        const ordered = orderedPhotos(photo.month);
        const from = ordered.indexOf(photo);
        const to = direction === "up" ? Math.min(from + 1, ordered.length - 1)
            : direction === "down" ? Math.max(from - 1, 0)
                : direction === "top" ? ordered.length - 1 : 0;
        closePhotoMenu();
        if (from === to) return;
        const before = snapshot();
        ordered.splice(from, 1);
        ordered.splice(to, 0, photo);
        ordered.forEach((item, index) => { item.z = index + 1; });
        record(before);
        render();
    }

    async function checkedImage(file) {
        if (!Object.hasOwn(imageTypes, file.type)) throw new Error(`Unsupported photo format: ${file.name}. Use JPEG, PNG, WebP, or GIF.`);
        try {
            const bitmap = await createImageBitmap(file);
            const dimensions = { width: bitmap.width, height: bitmap.height };
            bitmap.close();
            return dimensions;
        } catch (error) {
            throw new Error(`Cannot read photo: ${file.name}.`, { cause: error });
        }
    }

    async function importPhotos(files, targetMonth) {
        if (files.length === 0) return;
        const pending = [];
        try {
            for (const file of files) {
                let localFile;
                try {
                    localFile = new File([await file.arrayBuffer()], file.name, { type: file.type });
                } catch (error) {
                    throw new Error(`Cannot import photo ${file.name}: ${error.message}`, { cause: error });
                }
                const dimensions = await checkedImage(localFile);
                const id = crypto.randomUUID();
                const photo = model.fitPhotoToImage({
                    id, path: `images/${id}.${imageTypes[file.type]}`, month: targetMonth,
                    x: 5, y: 5, width: 40, height: 40, rotation: 0, imageRotation: 0,
                    z: Math.max(0, ...project.photos.map(item => item.z)) + pending.length + 1
                }, dimensions, project.inset);
                pending.push({ photo, file: localFile, dimensions, url: URL.createObjectURL(localFile) });
            }
            model.validateProject({ ...project, photos: [...project.photos, ...pending.map(item => item.photo)] });
        } catch (error) {
            for (const item of pending) URL.revokeObjectURL(item.url);
            throw error;
        }
        const before = snapshot();
        for (const item of pending) {
            images.set(item.photo.id, { file: item.file, dimensions: item.dimensions, url: item.url, saved: false });
            project.photos.push(item.photo);
        }
        record(before);
        render();
        setActiveMonth(targetMonth);
        showStatus(`${pending.length} photo${pending.length === 1 ? "" : "s"} added. Save to copy them to the project folder.`);
    }

    function releaseImages() {
        for (const image of images.values()) URL.revokeObjectURL(image.url);
    }

    function confirmDiscard() {
        return !isDirty() || window.confirm("Discard unsaved changes to this project?");
    }

    async function pickFolder(mode) {
        if (!window.showDirectoryPicker) {
            throw new Error("Folder access is unavailable. Open index.html directly in a supported Chromium desktop browser.");
        }
        return window.showDirectoryPicker({ mode });
    }

    async function openProject() {
        if (!confirmDiscard()) return;
        const chosen = await pickFolder("read");
        await loadProject(chosen);
        rememberEditorView();
        try {
            await recentFolder(chosen);
        } catch (error) {
            showStatus("Project opened, but its folder could not be remembered for next time.", true, error);
        }
    }

    async function loadProject(chosen, view = null) {
        const file = await (await chosen.getFileHandle("project.json")).getFile();
        let parsed;
        try {
            parsed = model.validateProject(JSON.parse(await file.text()));
        } catch (error) {
            throw new Error(`Cannot open project.json: ${error.message}`, { cause: error });
        }
        const loaded = new Map();
        let adjusted = 0;
        const saved = structuredClone(parsed);
        try {
            const imageFolder = parsed.photos.length ? await chosen.getDirectoryHandle("images") : null;
            for (const photo of parsed.photos) {
                const name = photo.path.slice("images/".length);
                const source = await (await imageFolder.getFileHandle(name)).getFile();
                const image = new File([await source.arrayBuffer()], source.name, { type: source.type });
                const dimensions = await checkedImage(image);
                loaded.set(photo.id, { file: image, dimensions, url: URL.createObjectURL(image), saved: true });
            }
            for (const [index, photo] of parsed.photos.entries()) {
                if (photo.imageX === undefined) {
                    parsed.photos[index] = photo.cropX === undefined
                        ? model.fitPhotoToImage(photo, loaded.get(photo.id).dimensions, parsed.inset)
                        : model.convertCroppedPhoto(photo, loaded.get(photo.id).dimensions, parsed.inset);
                    adjusted++;
                }
            }
        } catch (error) {
            for (const image of loaded.values()) URL.revokeObjectURL(image.url);
            throw new Error(`Cannot load a project photo: ${error.message}`, { cause: error });
        }
        releaseImages();
        images = loaded;
        project = parsed;
        month = view?.month ?? 0;
        folder = chosen;
        selectedIds = new Set();
        undoStack = [];
        redoStack = [];
        savedProject = saved;
        render();
        elements.workspace.scrollTo(view?.left ?? 0, view?.top ?? 0);
        showStatus(adjusted
            ? `Opened ${chosen.name}. Updated ${adjusted} older photo frame${adjusted === 1 ? "" : "s"} to match the visible image; save to keep this change.`
            : `Opened ${chosen.name}.`);
    }

    async function ensureWritePermission(handle) {
        const options = { mode: "readwrite" };
        if (await handle.queryPermission(options) === "granted" || await handle.requestPermission(options) === "granted") return;
        throw new Error("Write permission was denied. Allow access to save the project.");
    }

    async function writeFile(handle, data) {
        const writer = await handle.createWritable();
        try {
            await writer.write(data);
            await writer.close();
        } catch (error) {
            try {
                await writer.abort();
            } catch (abortError) {
                throw new AggregateError([error, abortError], "File write failed and could not be aborted.");
            }
            throw error;
        }
    }

    async function removeUnusedImages(directory, photos) {
        let imageFolder;
        try {
            imageFolder = await directory.getDirectoryHandle("images");
        } catch (error) {
            if (error.name === "NotFoundError") return 0;
            throw error;
        }
        const referenced = new Set(photos.map(photo => photo.path.slice("images/".length)));
        let removed = 0;
        for await (const [name, entry] of imageFolder.entries()) {
            if (entry.kind !== "file" || !managedImageName.test(name) || referenced.has(name)) continue;
            await imageFolder.removeEntry(name);
            removed++;
        }
        return removed;
    }

    async function saveProject(asCopy = false) {
        const data = snapshot();
        model.validateProject(data);
        const chosen = asCopy || !folder ? await pickFolder("readwrite") : folder;
        if (asCopy && folder && await chosen.isSameEntry(folder)) {
            throw new Error("Choose a different folder for Save As. Use Save for the current folder.");
        }
        await ensureWritePermission(chosen);
        if (asCopy || !folder) {
            let existingProject = false;
            try {
                await chosen.getFileHandle("project.json");
                existingProject = true;
            } catch (error) {
                if (error.name !== "NotFoundError") throw error;
            }
            if (existingProject && !window.confirm("Replace the existing project.json in this folder?")) {
                showStatus("Save cancelled.");
                return;
            }
        }
        if (data.photos.length) {
            const needsCopy = asCopy || data.photos.some(photo => !images.get(photo.id)?.saved);
            const imageFolder = await chosen.getDirectoryHandle("images", { create: needsCopy });
            for (const photo of data.photos) {
                const image = images.get(photo.id);
                if (!image) throw new Error(`Photo is unavailable: ${photo.path}.`);
                const name = photo.path.slice("images/".length);
                try {
                    if (image.saved && !asCopy) await imageFolder.getFileHandle(name);
                    else {
                        await writeFile(await imageFolder.getFileHandle(name, { create: true }), image.file);
                        if (!asCopy) image.saved = true;
                    }
                } catch (error) {
                    throw new Error(`Cannot save photo ${photo.path}: ${error.message}`, { cause: error });
                }
            }
        }
        try {
            await writeFile(await chosen.getFileHandle("project.json", { create: true }), JSON.stringify(data, null, 2) + "\n");
        } catch (error) {
            throw new Error(`Cannot save project.json: ${error.message}`, { cause: error });
        }
        folder = chosen;
        for (const photo of data.photos) images.get(photo.id).saved = true;
        savedProject = data;
        updateControls();
        let status = `Saved to ${chosen.name}.`;
        let warning = false;
        try {
            const removed = await removeUnusedImages(chosen, data.photos);
            if (removed) status += ` Removed ${removed} unused image${removed === 1 ? "" : "s"}.`;
        } catch (error) {
            status += " Could not remove unused images.";
            warning = true;
            logError("Could not remove unused images after saving.", error);
        }
        try {
            await recentFolder(chosen);
        } catch (error) {
            status += " Could not remember this folder for next time.";
            warning = true;
            logError("Could not remember the project folder after saving.", error);
        }
        showStatus(status, warning, warning ? new Error("Post-save housekeeping failed.") : undefined);
    }

    async function runTask(task) {
        if (busy) {
            showStatus("Finish the current file operation before trying again.", true);
            return;
        }
        busy = true;
        closePhotoMenu();
        elements.workspace.inert = true;
        updateControls();
        try {
            await task();
        } catch (error) {
            if (error.name === "AbortError") showStatus("Folder selection cancelled.");
            else showStatus(error.message, true, error);
        } finally {
            busy = false;
            elements.workspace.inert = false;
            updateControls();
        }
    }

    function setActiveMonth(index) {
        if (month === index) return;
        month = index;
        document.querySelectorAll(".page").forEach(page => {
            const active = Number(page.dataset.month) === month;
            page.classList.toggle("active", active);
            page.parentElement.classList.toggle("active", active);
        });
        updateControls();
        rememberEditorView();
    }

    function focusMonth(index) {
        setActiveMonth((index + 12) % 12);
        navigating = true;
        document.querySelectorAll(".page-frame")[month].scrollIntoView({ behavior: "instant", block: "start", inline: "nearest" });
        rememberEditorView();
        requestAnimationFrame(() => { navigating = false; });
    }

    function updateMonthFromScroll() {
        if (navigating) return;
        const workspace = elements.workspace.getBoundingClientRect();
        let closest = null;
        let distance = Infinity;
        document.querySelectorAll(".page-frame").forEach((frame, index) => {
            const bounds = frame.getBoundingClientRect();
            if (bounds.right <= workspace.left || bounds.left >= workspace.right ||
                bounds.bottom <= workspace.top || bounds.top >= workspace.bottom) return;
            const offset = Math.max(0, bounds.top - workspace.top) + Math.max(0, bounds.left - workspace.left);
            if (offset < distance) {
                closest = index;
                distance = offset;
            }
        });
        if (closest !== null) setActiveMonth(closest);
    }

    document.getElementById("new").addEventListener("click", () => {
        if (!confirmDiscard()) return;
        releaseImages();
        images = new Map();
        project = model.blankProject();
        month = 0;
        folder = null;
        selectedIds = new Set();
        undoStack = [];
        redoStack = [];
        savedProject = snapshot();
        render();
        elements.workspace.scrollTo(0, 0);
        rememberEditorView();
        showStatus("New project.");
    });
    document.getElementById("open").addEventListener("click", () => runTask(openProject));
    document.getElementById("save").addEventListener("click", () => runTask(saveProject));
    document.getElementById("save-as").addEventListener("click", () => runTask(() => saveProject(true)));
    document.getElementById("settings").addEventListener("click", () => {
        elements.settingsForm.elements.year.value = project.year;
        elements.settingsForm.elements.language.value = project.language;
        elements.settingsForm.elements.inset.value = project.inset;
        elements.settingsForm.elements.showYear.checked = project.showYear;
        elements.settingsForm.elements.showFullDayNames.checked = project.showFullDayNames;
        elements.settingsDialog.showModal();
    });
    document.getElementById("help").addEventListener("click", () => elements.helpDialog.showModal());
    document.getElementById("close-help").addEventListener("click", () => elements.helpDialog.close());
    elements.helpDialog.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        elements.helpDialog.close();
    });
    document.getElementById("cancel-settings").addEventListener("click", () => elements.settingsDialog.close());
    elements.settingsForm.addEventListener("submit", event => {
        event.preventDefault();
        const before = snapshot();
        const year = Number(elements.settingsForm.elements.year.value);
        const inset = Number(elements.settingsForm.elements.inset.value);
        const candidate = {
            ...project, year, inset, language: elements.settingsForm.elements.language.value,
            showYear: elements.settingsForm.elements.showYear.checked,
            showFullDayNames: elements.settingsForm.elements.showFullDayNames.checked
        };
        try {
            model.validateProject(candidate);
        } catch (error) {
            showStatus(error.message, true, error);
            return;
        }
        project = candidate;
        record(before);
        elements.settingsDialog.close();
        render();
    });
    document.getElementById("texts").addEventListener("click", () => {
        monthOptions(elements.textForm.elements.month, month);
        elements.textForm.elements.day.value = "";
        elements.textForm.elements.text.value = "";
        elements.textError.textContent = "";
        renderTextList();
        elements.textsDialog.showModal();
    });
    document.getElementById("close-texts").addEventListener("click", () => elements.textsDialog.close());
    elements.textForm.addEventListener("submit", event => {
        event.preventDefault();
        const monthValue = elements.textForm.elements.month.value;
        if (!saveTextEntry(null, monthValue, elements.textForm.elements.day.value, elements.textForm.elements.text.value)) return;
        elements.textForm.reset();
        elements.textForm.elements.month.value = monthValue;
        elements.textForm.elements.day.focus();
    });
    elements.textForm.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
            event.target.tagName === "BUTTON") return;
        event.preventDefault();
        elements.textForm.requestSubmit();
    });
    function undo() {
        if (!undoStack.length) return;
        redoStack.push(snapshot());
        project = undoStack.pop();
        selectedIds = new Set();
        render();
        if (elements.textsDialog.open) renderTextList();
    }

    function redo() {
        if (!redoStack.length) return;
        undoStack.push(snapshot());
        project = redoStack.pop();
        selectedIds = new Set();
        render();
        if (elements.textsDialog.open) renderTextList();
    }
    elements.undo.addEventListener("click", undo);
    elements.redo.addEventListener("click", redo);
    document.getElementById("text-undo").addEventListener("click", undo);
    document.getElementById("text-redo").addEventListener("click", redo);
    document.getElementById("previous").addEventListener("click", () => {
        focusMonth(month + 11);
    });
    document.getElementById("next").addEventListener("click", () => {
        focusMonth(month + 1);
    });
    for (const [id, delta] of [["zoom-in", .1], ["zoom-out", -.1]]) {
        document.getElementById(id).addEventListener("click", () => {
            const nextZoom = clamp(Math.round((zoom + delta) * 100) / 100, .35, 3);
            if (nextZoom === zoom) return;
            zoom = nextZoom;
            elements.pages.style.setProperty("--editor-scale", zoom);
            updateControls();
            focusMonth(month);
        });
    }
    window.addEventListener("beforeprint", () => {
        document.title = folder ? folder.name : "Untitled project";
    });
    window.addEventListener("afterprint", () => {
        document.title = applicationTitle;
    });
    document.getElementById("print").addEventListener("click", () => window.print());
    document.getElementById("remove-photo").addEventListener("click", () => {
        closePhotoMenu();
        removePhoto();
    });
    for (const [id, direction] of [["layer-up", "up"], ["layer-down", "down"], ["layer-top", "top"], ["layer-bottom", "bottom"]]) {
        document.getElementById(id).addEventListener("click", () => movePhotoLayer(direction));
    }
    document.addEventListener("pointerdown", event => {
        if (!elements.photoMenu.contains(event.target)) closePhotoMenu();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Shift") document.body.classList.add("crop-mode");
    });
    document.addEventListener("keyup", event => {
        if (event.key === "Shift") document.body.classList.remove("crop-mode");
    });
    window.addEventListener("blur", () => document.body.classList.remove("crop-mode"));
    elements.workspace.addEventListener("scroll", () => {
        closePhotoMenu();
        updateMonthFromScroll();
        rememberEditorView();
    });
    window.addEventListener("pagehide", rememberEditorView);
    window.addEventListener("resize", closePhotoMenu);
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !elements.photoMenu.hidden) {
            event.preventDefault();
            closePhotoMenu();
            const photo = Array.from(document.querySelectorAll(".photo")).find(element => element.dataset.id === menuPhotoId);
            photo?.focus({ preventScroll: true });
            return;
        }
        if (elements.textsDialog.open) {
            if (!event.target.closest("input, textarea, select") && (event.ctrlKey || event.metaKey) &&
                !event.altKey && ["z", "y"].includes(event.key.toLowerCase())) {
                event.preventDefault();
                const redoAction = event.key.toLowerCase() === "y" || event.shiftKey;
                (redoAction ? redo : undo)();
            }
            return;
        }
        if (event.target.closest("input, textarea, select, [contenteditable]") ||
            elements.settingsDialog.open || elements.helpDialog.open || busy) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && ["z", "y"].includes(event.key.toLowerCase())) {
            event.preventDefault();
            const redo = event.key.toLowerCase() === "y" || event.shiftKey;
            (redo ? elements.redo : elements.undo).click();
            return;
        }
        const direction = {
            ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]
        }[event.key];
        if (direction && selectedIds.size && !event.altKey && !event.metaKey) {
            event.preventDefault();
            adjustSelectedPhotos(event, ...direction);
            return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if ((event.key === "Delete" || event.key === "Backspace") && selectedIds.size) {
            event.preventDefault();
            removePhoto();
            return;
        }
        const action = {
            PageUp: "previous", PageDown: "next",
            "+": "zoom-in", "=": "zoom-in", Add: "zoom-in",
            "-": "zoom-out", "_": "zoom-out", Subtract: "zoom-out"
        }[event.key];
        if (!action) return;
        event.preventDefault();
        document.getElementById(action).click();
    });
    window.addEventListener("beforeunload", event => {
        if (isDirty()) event.preventDefault();
    });

    async function restoreLastSession(view) {
        busy = true;
        elements.workspace.inert = true;
        updateControls();
        try {
            const handle = await recentFolder();
            if (handle) {
                if (await handle.queryPermission({ mode: "read" }) === "granted") {
                    await loadProject(handle, view);
                } else {
                    showStatus("The last project needs folder permission. Select Open to choose its folder.", true);
                }
            }
        } catch (error) {
            showStatus("Could not reopen the last project. Select Open to choose its folder.", true, error);
        } finally {
            if (!folder && view) elements.workspace.scrollTo(view.left, view.top);
            restoringSession = false;
            busy = false;
            elements.workspace.inert = false;
            updateControls();
        }
    }

    let initialView = null;
    try {
        initialView = readEditorView();
        if (initialView) {
            zoom = initialView.zoom;
            month = initialView.month;
        }
    } catch (error) {
        showStatus("Could not restore the last editor view.", true, error);
    }
    render();
    void restoreLastSession(initialView);
})();
