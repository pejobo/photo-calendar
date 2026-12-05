"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../model.js");

const { blankProject, daysInMonth, firstDayOffset, weekRows, fitPhotoToImage, convertCroppedPhoto, validateProject } =
    globalThis.PhotoCalendarModel;

test("calendar dates account for leap years and both week starts", () => {
    assert.equal(daysInMonth(2024, 1), 29);
    assert.equal(daysInMonth(2025, 1), 28);
    assert.equal(firstDayOffset(2026, 1, "de"), 6);
    assert.equal(firstDayOffset(2026, 1, "en"), 0);
    assert.equal(weekRows(2026, 1, "de"), 5);
    assert.equal(weekRows(2026, 1, "en"), 4);
    assert.equal(weekRows(2026, 7, "de"), 6);
});

test("February 29 notes survive a non-leap year", () => {
    const project = blankProject(2024);
    project.notes["02-29"] = "Leap day";
    project.year = 2025;
    assert.equal(validateProject(project).notes["02-29"], "Leap day");
});

test("projects reject unsafe image paths and invalid placements", () => {
    const project = blankProject();
    const id = "550e8400-e29b-41d4-a716-446655440000";
    project.photos.push({
        id, path: `images/${id}.png`, month: 0, x: 5, y: 5,
        width: 40, height: 40, rotation: 0, z: 1
    });
    assert.equal(validateProject(project).photos.length, 1);
    project.photos[0].path = "images/../../private.png";
    assert.throws(() => validateProject(project), /Invalid photo 1: image path or duplicate identifier/);
    project.photos[0].path = `images/${id}.png`;
    project.photos[0].x = 90;
    assert.throws(() => validateProject(project), /Invalid photo 1: frame is outside the page/);
});

test("note keys must be real dates while February 29 is retained", () => {
    const project = blankProject();
    project.notes["02-29"] = "Keep";
    assert.equal(validateProject(project).notes["02-29"], "Keep");
    project.notes["02-30"] = "Reject";
    assert.throws(() => validateProject(project), /Invalid note/);
});

test("notes must fit within forty characters and three lines", () => {
    const project = blankProject();
    project.notes["01-01"] = "One\nTwo\nThree";
    assert.equal(validateProject(project).notes["01-01"], "One\nTwo\nThree");
    project.notes["01-01"] = "1\n2\n3\n4";
    assert.throws(() => validateProject(project), /Invalid note/);
    project.notes["01-01"] = "x".repeat(41);
    assert.throws(() => validateProject(project), /Invalid note/);
});

test("month heading preference defaults to showing the year for existing projects", () => {
    const project = blankProject();
    delete project.showYear;
    assert.equal(validateProject(project).showYear, true);
    project.showYear = false;
    assert.equal(validateProject(project).showYear, false);
    project.showYear = "false";
    assert.throws(() => validateProject(project), /Invalid year/);
});

test("full weekday names default on and both display preferences survive validation", () => {
    const project = blankProject();
    delete project.showFullDayNames;
    assert.equal(validateProject(project).showFullDayNames, true);
    project.showYear = false;
    project.showFullDayNames = false;
    const saved = validateProject(JSON.parse(JSON.stringify(project)));
    assert.equal(saved.showYear, false);
    assert.equal(saved.showFullDayNames, false);
    project.showFullDayNames = "false";
    assert.throws(() => validateProject(project), /display preference/);
});

test("photo selection frame fits the visible image inside an older square placement", () => {
    const photo = { x: 5, y: 5, width: 40, height: 40 };
    const fitted = fitPhotoToImage(photo, { width: 800, height: 400 }, 10);
    assert.equal(fitted.width, 40);
    assert.ok(fitted.height < 25);
    assert.ok(fitted.y > 5);
    assert.equal(fitted.imageX, fitted.x);
    assert.equal(fitted.imageY, fitted.y);
    assert.equal(fitted.imageWidth, fitted.width);
    assert.equal(fitted.imageHeight, fitted.height);
});

test("previous crop offsets convert to a fixed-size underlying image", () => {
    const old = { x: 10, y: 10, width: 20, height: 20, cropX: 75, cropY: 50 };
    const converted = convertCroppedPhoto(old, { width: 800, height: 400 }, 10);
    assert.ok(converted.imageWidth > old.width);
    assert.ok(converted.imageX < old.x);
    assert.equal(converted.imageHeight, old.height);
    assert.equal(converted.cropX, undefined);
});

test("fixed image geometry is validated and older photos remain readable", () => {
    const project = blankProject();
    const id = "550e8400-e29b-41d4-a716-446655440000";
    project.photos.push({
        id, path: `images/${id}.png`, month: 0, x: 5, y: 5,
        width: 40, height: 40, rotation: 0, z: 1
    });
    assert.equal(validateProject(project).photos.length, 1);
    assert.equal(validateProject(project).photos[0].imageRotation, 0);
    project.photos[0].imageRotation = 45;
    assert.equal(validateProject(project).photos[0].imageRotation, 45);
    project.photos[0].imageRotation = 361;
    assert.throws(() => validateProject(project), /Invalid photo/);
    project.photos[0].imageRotation = 0;
    project.photos[0].cropX = 25;
    project.photos[0].cropY = 75;
    assert.equal(validateProject(project).photos[0].cropY, 75);
    project.photos[0].cropX = 101;
    assert.throws(() => validateProject(project), /Invalid photo/);
    delete project.photos[0].cropX;
    delete project.photos[0].cropY;
    Object.assign(project.photos[0], { imageX: 5, imageY: 5, imageWidth: 40, imageHeight: 40 });
    assert.equal(validateProject(project).photos[0].imageWidth, 40);
    project.photos[0].imageWidth = 30;
    assert.throws(() => validateProject(project), /Invalid photo 1: image placement does not cover the crop frame/);
});
