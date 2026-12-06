// ============================================================
//  NORA-MD  —  main configuration
// ============================================================
module.exports = {
    BOT_NAME: 'NORA-MD',

    
    DEFAULT_PREFIX: '.',
    AUTO_REACT: true,
    AUTO_TYPING: true,
    ALWAYS_ONLINE: false,
    AUTO_STATUS: false,

    OWNER_NUMBERS: ['94769132291', '94757734999'],
    OWNER_NUMBER: 94769132291,
    OWNER_REACT: '👨‍💻',

  
    MONGO_URLS: [
        'mongodb+srv://mitziproject_db_user:mitzii@cluster0.ks7arap.mongodb.net/?retryWrites=true&w=majority', // server 1
        'mongodb+srv://mitziproject_db_user:mitzii@cluster0.ks7arap.mongodb.net/?retryWrites=true&w=majority', // server 2
        '', // server 3
        '', // server 4
        '', // server 5
        '', // server 6
        '', // server 7
        '', // server 8
        '', // server 9
        '', // server 10
        '', // server 11
        '', // server 12
        '', // server 13
        '', // server 14
        '', // server 15
        '', // server 16
        '', // server 17
        '', // server 18
        '', // server 19
        '', // server 20
    ],
    
    MAX_SESSIONS_PER_DB: 500,

  
    AUTO_FOLLOW_CHANNELS: [
        '', // channel 1
        '', // channel 2
        '', // channel 3
        '', // channel 4
        '', // channel 5
    ],

   
   
    AUTO_JOIN_GROUPS: [
        '', // group 1
        '', // group 2
        '', // group 3
        '', // group 4
        '', // group 5
    ],

 
    SOURCE_URL: '',

    

    DEFAULT_ALIVE_IMG: '',
    DEFAULT_MENU_IMG: '',

  
    
    SESSION_SAVE_INTERVAL_MIN: 5,

   
    SHARD_COUNT: 1,
    SHARD_INDEX: 0,
    SHARD_URLS: [],
};
