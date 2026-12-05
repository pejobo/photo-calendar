"use strict";

(function () {
    const IMAGE_PATH = /^images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$/;
    const NOTE_KEY = /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

    function blankProject(year = new Date().getFullYear()) {
        return { version: 1, year, language: "de", inset: 10, showYear: true, showFullDayNames: true, notes: {}, photos: [] };
    }

    function daysInMonth(year, month) {
        return new Date(year, month + 1, 0).getDate();
    }

    function firstDayOffset(year, month, language) {
        const day = new Date(year, month, 1).getDay();
        return language === "de" ? (day + 6) % 7 : day;
    }

    function weekRows(year, month, language) {
        return Math.ceil((firstDayOffset(year, month, language) + daysInMonth(year, month)) / 7);
    }

    function validNumber(value, min, max) {
        return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
    }

    function fitPhotoToImage(photo, dimensions, inset) {
        const ratio = dimensions.height / dimensions.width * (210 - 2 * inset) / ((297 - 2 * inset) * 2 / 3);
        const width = Math.min(photo.width, photo.height / ratio);
        const height = width * ratio;
        if (width < 1 || height < 1) throw new Error("The photo is too narrow or wide for the page.");
        const x = photo.x + (photo.width - width) / 2;
        const y = photo.y + (photo.height - height) / 2;
        return {
            ...photo, x, y, width, height, imageX: x, imageY: y, imageWidth: width, imageHeight: height
        };
    }

    function convertCroppedPhoto(photo, dimensions, inset) {
        const ratio = dimensions.height / dimensions.width * (210 - 2 * inset) / ((297 - 2 * inset) * 2 / 3);
        const imageWidth = Math.max(photo.width, photo.height / ratio);
        const imageHeight = imageWidth * ratio;
        const { cropX, cropY, ...placement } = photo;
        return {
            ...placement, imageWidth, imageHeight,
            imageX: photo.x - (imageWidth - photo.width) * cropX / 100,
            imageY: photo.y - (imageHeight - photo.height) * cropY / 100
        };
    }

    function validateProject(value) {
        if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1) {
            throw new Error("Unsupported or invalid project format (expected version 1).");
        }
        if (!Number.isInteger(value.year) || value.year < 1900 || value.year > 9999 ||
            !["de", "en"].includes(value.language) || !validNumber(value.inset, 0, 25) ||
            (value.showYear !== undefined && typeof value.showYear !== "boolean") ||
            (value.showFullDayNames !== undefined && typeof value.showFullDayNames !== "boolean")) {
            throw new Error("Invalid year, language, page inset, or display preference.");
        }
        if (!value.notes || typeof value.notes !== "object" || Array.isArray(value.notes) ||
            !Array.isArray(value.photos)) {
            throw new Error("Invalid notes or photo list.");
        }
        for (const [key, text] of Object.entries(value.notes)) {
            const match = NOTE_KEY.exec(key);
            if (!match || Number(match[2]) > daysInMonth(2000, Number(match[1]) - 1) ||
                typeof text !== "string" || text.length > 40 || text.split("\n").length > 3) {
                throw new Error(`Invalid note: ${key}.`);
            }
        }
        const ids = new Set();
        for (const [index, photo] of value.photos.entries()) {
            const hasImagePlacement = photo?.imageX !== undefined || photo?.imageY !== undefined ||
                photo?.imageWidth !== undefined || photo?.imageHeight !== undefined;
            if (!photo || typeof photo !== "object" || !IMAGE_PATH.test(photo.path) ||
                typeof photo.id !== "string" || photo.path !== `images/${photo.id}.${photo.path.split(".").pop()}` ||
                ids.has(photo.id)) {
                throw new Error(`Invalid photo ${index + 1}: image path or duplicate identifier.`);
            }
            if (!Number.isInteger(photo.month) || photo.month < 0 || photo.month > 11 ||
                !validNumber(photo.x, 0, 100) || !validNumber(photo.y, 0, 100) ||
                !validNumber(photo.width, 1, 100) || !validNumber(photo.height, 1, 100) ||
                photo.x + photo.width > 100.001 || photo.y + photo.height > 100.001) {
                throw new Error(`Invalid photo ${index + 1}: frame is outside the page or too small.`);
            }
            if (!validNumber(photo.rotation, -360, 360) ||
                (photo.imageRotation !== undefined && !validNumber(photo.imageRotation, -360, 360))) {
                throw new Error(`Invalid photo ${index + 1}: rotation is outside the allowed range.`);
            }
            if (!Number.isInteger(photo.z) || photo.z < 0) {
                throw new Error(`Invalid photo ${index + 1}: stacking order is invalid.`);
            }
            if ((photo.cropX === undefined && photo.cropY !== undefined) ||
                (photo.cropY === undefined && photo.cropX !== undefined) ||
                (photo.cropX !== undefined && (!validNumber(photo.cropX, 0, 100) || !validNumber(photo.cropY, 0, 100)))) {
                throw new Error(`Invalid photo ${index + 1}: crop offsets are invalid.`);
            }
            if (hasImagePlacement && (photo.cropX !== undefined ||
                    !validNumber(photo.imageWidth, 1, 10000) || !validNumber(photo.imageHeight, 1, 10000) ||
                    !validNumber(photo.imageX, -10000, 100) || !validNumber(photo.imageY, -10000, 100) ||
                    photo.imageX > photo.x + .001 || photo.imageY > photo.y + .001 ||
                    photo.imageX + photo.imageWidth < photo.x + photo.width - .001 ||
                    photo.imageY + photo.imageHeight < photo.y + photo.height - .001)) {
                throw new Error(`Invalid photo ${index + 1}: image placement does not cover the crop frame.`);
            }
            ids.add(photo.id);
        }
        return {
            version: 1, year: value.year, language: value.language, inset: value.inset,
            showYear: value.showYear ?? true, showFullDayNames: value.showFullDayNames ?? true,
            notes: { ...value.notes }, photos: value.photos.map(photo => ({ imageRotation: 0, ...photo }))
        };
    }

    globalThis.PhotoCalendarModel = {
        blankProject, daysInMonth, firstDayOffset, weekRows, fitPhotoToImage, convertCroppedPhoto, validateProject
    };
})();
