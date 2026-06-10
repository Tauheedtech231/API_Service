/* eslint-disable @typescript-eslint/no-explicit-any */
// app/api/public/sections/route.ts
import { NextRequest, NextResponse } from 'next/server';
import mysql from 'mysql2/promise';
import { readFile } from 'fs/promises';
import path from 'path';

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  connectTimeout: 60000,
});

const STORAGE_BASE = process.env.STORAGE_PATH || '/storage';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function GET(request: NextRequest) {
  let connection;
  
  try {
    const searchParams = request.nextUrl.searchParams;
    const college_id = searchParams.get('college_id');
    const section_name = searchParams.get('section_name');
    // ✅ template_id is optional now - we'll get from database
    
    console.log('📥 [API] Request received:', { college_id, section_name });
    
    if (!college_id || !section_name) {
      console.log('❌ [API] Missing parameters');
      return NextResponse.json({ error: 'Missing parameters: college_id and section_name required' }, { status: 400, headers: corsHeaders });
    }
    
    connection = await pool.getConnection();
    console.log('✅ Database connected successfully');
    
    // ✅ STEP 1: Get college's template from database (not from frontend)
    const [colleges] = await connection.execute(
      `SELECT id, name, template_id FROM colleges WHERE id = ?`,
      [college_id]
    );
    
    const college = (colleges as any[])[0];
    if (!college) {
      return NextResponse.json({ error: 'College not found' }, { status: 404, headers: corsHeaders });
    }
    
    const collegeTemplateId = college.template_id;
    console.log(`📌 College ${college_id} (${college.name}) uses template: ${collegeTemplateId}`);
    
    if (!collegeTemplateId) {
      console.log(`⚠️ College ${college_id} has no template assigned`);
      return NextResponse.json({ 
        success: false, 
        error: 'No template assigned to this college' 
      }, { status: 404, headers: corsHeaders });
    }
    
    // ✅ STEP 2: Check if section swap exists for this college
    const [overrides] = await connection.execute(
      `SELECT source_template_id, source_section_key 
       FROM college_template_sections 
       WHERE college_id = ? AND section_name = ? AND is_active = 1
       LIMIT 1`,
      [college_id, section_name.toLowerCase()]
    );
    
    let actualTemplateId = collegeTemplateId;
    let actualSectionKey = section_name.toLowerCase();
    let isSwapped = false;
    
    if ((overrides as any[]).length > 0) {
      const override = (overrides as any[])[0];
      actualTemplateId = override.source_template_id;
      actualSectionKey = override.source_section_key || section_name.toLowerCase();
      isSwapped = true;
      console.log(`🔄 [SWAP DETECTED] Section '${section_name}' swapped: Template ${collegeTemplateId} → Template ${actualTemplateId}`);
    } else {
      console.log(`ℹ️ [API] No swap found for section '${section_name}', using template ${collegeTemplateId}`);
    }
    
    // ✅ STEP 3: Check for custom content in college_template_sections
    const [customSections] = await connection.execute(
      `SELECT content, updated_at FROM college_template_sections 
       WHERE college_id = ? AND section_name = ? AND content IS NOT NULL
       LIMIT 1`,
      [college_id, section_name.toLowerCase()]
    );
    
    if ((customSections as any[]).length > 0 && (customSections as any[])[0]?.content) {
      let content = (customSections as any[])[0].content;
      if (typeof content === 'string') {
        try { 
          content = JSON.parse(content); 
          console.log(`✅ Custom content parsed as JSON`);
        } catch(e) {
          console.log(`⚠️ Custom content kept as string`);
        }
      }
      
      console.log(`📤 Returning CUSTOM CONTENT for ${section_name}`);
      return NextResponse.json({ 
        success: true, 
        content: content,
        meta: { source: 'custom', is_swapped: isSwapped }
      }, { headers: corsHeaders });
    }
    
    // ✅ STEP 4: Load section from template storage
    const sectionFilePath = path.join(
      STORAGE_BASE, 'templates', 
      `template_${actualTemplateId}`, 'sections', 
      `${actualSectionKey}.html`
    );
    
    console.log(`📂 Looking for file: ${sectionFilePath}`);
    
    try {
      let htmlContent = await readFile(sectionFilePath, 'utf8');
      console.log(`✅ Loaded HTML file (${htmlContent.length} chars)`);
      
      // ✅ Get college data for placeholder replacement
      const [collegeData] = await connection.execute(
        `SELECT id, name, email, phone, website, city, country, 
                logo as college_logo, description as college_description,
                principal_name, principal_message, student_count, faculty_count,
                established_year, tagline, mission, vision
         FROM colleges WHERE id = ?`,
        [college_id]
      );
      
      const data = (collegeData as any[])[0] || {};
      
      // ✅ Replace placeholders
      const replacements: Record<string, string> = {
        '{{college_name}}': data.name || '',
        '{{college_logo}}': data.college_logo || '/images/default-logo.png',
        '{{college_city}}': data.city || '',
        '{{college_country}}': data.country || '',
        '{{college_email}}': data.email || '',
        '{{college_phone}}': data.phone || '',
        '{{college_description}}': data.college_description || '',
        '{{principal_name}}': data.principal_name || '',
        '{{principal_message}}': data.principal_message || '',
        '{{student_count}}': data.student_count || '0',
        '{{faculty_count}}': data.faculty_count || '0',
        '{{established_year}}': data.established_year || '2020',
        '{{tagline}}': data.tagline || '',
        '{{mission}}': data.mission || '',
        '{{vision}}': data.vision || ''
      };
      
      for (const [key, value] of Object.entries(replacements)) {
        htmlContent = htmlContent.replace(new RegExp(key, 'g'), value);
      }
      
      // Extract CSS
      let cssContent = '';
      const cssMatch = htmlContent.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
      if (cssMatch) {
        cssContent = cssMatch[1];
        htmlContent = htmlContent.replace(/<style[^>]*>[\s\S]*?<\/style>/i, '');
      }
      
      console.log(`📤 Returning HTML mode for ${section_name} (swapped: ${isSwapped})`);
      return NextResponse.json({ 
        success: true, 
        content: { html: htmlContent, css: cssContent },
        meta: { 
          source: 'template', 
          is_swapped: isSwapped,
          actual_template_id: actualTemplateId,
          college_template_id: collegeTemplateId
        }
      }, { headers: corsHeaders });
      
    } catch (fileError) {
      console.log(`⚠️ Section file not found: ${sectionFilePath}`);
      
      // ✅ Fallback: Return college data as JSON
      const fallbackContent = {
        name: college.name || 'Institution',
        description: college.description || '',
        mission: college.mission || '',
        vision: college.vision || '',
        establishedYear: college.established_year || '2010',
        college_logo: college.logo || null
      };
      
      return NextResponse.json({ 
        success: true, 
        content: fallbackContent,
        meta: { source: 'fallback', is_swapped: isSwapped }
      }, { headers: corsHeaders });
    }
    
  } catch (error) {
    console.error('❌ [API] Error:', error);
    return NextResponse.json({ 
      error: 'Failed to fetch section content', 
      details: error instanceof Error ? error.message : 'Unknown error' 
    }, { status: 500, headers: corsHeaders });
  } finally {
    if (connection) {
      connection.release();
      console.log('🔌 Database connection released');
    }
  }
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}