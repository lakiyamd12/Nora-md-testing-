const axios = require('axios')
const fs = require('fs')
const path = require('path')
const mimes = require('mime-types')
const {fileTypeFromBuffer} = require('file-type')

// --- Original Functions ---
const getBuffer = async(url, options) => {
	try {
		options ? options : {}
		var res = await axios({
			method: 'get',
			url,
			headers: { 'DNT': 1, 'Upgrade-Insecure-Request': 1 },
			...options,
			responseType: 'arraybuffer'
		})
		return res.data
	} catch (e) { console.log(e) }
}

const getGroupAdmins = (participants) => {
	var admins = []
	for (let i of participants) {
		i.admin !== null  ? admins.push(i.id) : ''
	}
	return admins
}

const getRandom = (ext) => {
	return `${Math.floor(Math.random() * 10000)}${ext}`
}

const clockString = (ms) => {
    let h = isNaN(ms) ? '--' : Math.floor(ms / 3600000)
    let m = isNaN(ms) ? '--' : Math.floor(ms / 60000) % 60
    let s = isNaN(ms) ? '--' : Math.floor(ms / 1000) % 60
    return [h, m, s].map(v => v.toString().padStart(2, 0)).join(':')
}

const formatSize = (bytes) => {
    if (bytes >= 1000000000) { bytes = (bytes / 1000000000).toFixed(2) + ' GB'; }
    else if (bytes >= 1000000) { bytes = (bytes / 1000000).toFixed(2) + ' MB'; }
    else if (bytes >= 1000) { bytes = (bytes / 1000).toFixed(2) + ' KB'; }
    else if (bytes > 1) { bytes = bytes + ' bytes'; }
    else if (bytes == 1) { bytes = bytes + ' byte'; }
    else { bytes = '0 bytes'; }
    return bytes;
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// --- සියල්ල නිවැරදිව Export කිරීම ---
module.exports = { 
    getBuffer, 
    getGroupAdmins, 
    getRandom, 
    clockString, 
    formatSize, 
    sleep,
    // ප්ලගින් වල require කරලා තියෙන අමතර ඒවා
    h2k: (number) => { /* logic */ }, 
    isUrl: (url) => url.match(new RegExp(/https?:\/\/(www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&//=]*)/, 'gi')),
    Json: (obj) => JSON.stringify(obj, null, 2),
    runtime: (s) => clockString(s * 1000),
    fetchJson: async (url, options) => (await axios.get(url, { params: options })).data,
    jsonformat: (string) => JSON.stringify(string, null, 2)
};
